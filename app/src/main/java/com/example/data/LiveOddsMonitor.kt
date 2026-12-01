package com.example.data

import android.util.Log
import com.example.model.FixtureOverview
import com.example.model.OddsMonitorConfig
import com.example.model.OddsMonitorState
import com.example.model.OddsShiftAlert
import com.example.model.OddsSnapshot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import kotlin.math.abs

private const val TAG = "LiveOddsMonitor"

/**
 * Monitors live sports odds from The Odds API via [LiveSportsDataService],
 * tracks real-time price movements, and emits [OddsShiftAlert]s when odds shift
 * beyond [OddsMonitorConfig.shiftThresholdPct] or unlock new +EV edges.
 */
class LiveOddsMonitor(
    private val sportsDataService: LiveSportsDataService,
    private val modelProbabilityProvider: () -> Map<String, Double> = { emptyMap() },
    private val onNewPositiveEvAlert: (OddsShiftAlert) -> Unit = {}
) {
    private val _state = MutableStateFlow(OddsMonitorState())
    val state: StateFlow<OddsMonitorState> = _state.asStateFlow()

    private var config = OddsMonitorConfig()
    private var pollingJob: Job? = null

    fun updateConfig(newConfig: OddsMonitorConfig) {
        config = newConfig
        _state.update { it.copy(activeSportKey = newConfig.sportKey) }
    }

    fun startPolling(scope: CoroutineScope) {
        if (pollingJob?.isActive == true) return
        pollingJob = scope.launch {
            while (isActive) {
                pollOnce()
                delay(config.pollIntervalSeconds.coerceAtLeast(15L) * 1000L)
            }
        }
    }

    fun stopPolling() {
        pollingJob?.cancel()
        pollingJob = null
        _state.update { it.copy(isPolling = false) }
    }

    suspend fun pollOnce(forceRefresh: Boolean = true): List<OddsShiftAlert> {
        _state.update { it.copy(isPolling = true, lastError = null) }
        return try {
            val activeKey = resolveSportKeyIfNeeded(config.sportKey)
            val json = sportsDataService.fetchLiveMatchOddsJson(
                sportKey = activeKey,
                forceRefresh = forceRefresh
            )
            if (json.has("error")) {
                val err = json.optString("error", "Odds API error")
                _state.update { it.copy(isPolling = false, lastError = err) }
                return emptyList()
            }

            val nowMs = System.currentTimeMillis()
            val incoming = parseSnapshots(json, activeKey, nowMs)
            val modelProbs = modelProbabilityProvider()
            val prevSnapshots = _state.value.latestSnapshots

            val newAlerts = evaluateOddsSnapshots(
                previous = prevSnapshots,
                incoming = incoming,
                modelProbabilitiesPct = modelProbs,
                shiftThresholdPct = config.shiftThresholdPct,
                minEvEdgePct = config.minEvEdgePct,
                nowMs = nowMs
            )

            val mergedSnapshots = prevSnapshots.toMutableMap().apply {
                incoming.forEach { put(it.snapshotKey, it) }
            }

            _state.update { current ->
                current.copy(
                    isPolling = false,
                    lastPollTimestampMs = nowMs,
                    activeSportKey = activeKey,
                    trackedMarketsCount = mergedSnapshots.size,
                    latestSnapshots = mergedSnapshots,
                    alerts = (newAlerts + current.alerts).take(50),
                    lastError = null
                )
            }

            newAlerts.filter { it.isNewPositiveEv }.forEach(onNewPositiveEvAlert)
            newAlerts
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Live odds poll failed", e)
            _state.update {
                it.copy(
                    isPolling = false,
                    lastError = e.localizedMessage ?: "Failed to poll live odds."
                )
            }
            emptyList()
        }
    }

    fun dismissAlert(alertId: String) {
        _state.update { state ->
            state.copy(alerts = state.alerts.filterNot { it.id == alertId })
        }
    }

    fun markAllAlertsRead() {
        _state.update { state ->
            state.copy(alerts = state.alerts.map { it.copy(isUnread = false) })
        }
    }

    fun clearAlerts() {
        _state.update { it.copy(alerts = emptyList()) }
    }

    private suspend fun resolveSportKeyIfNeeded(preferredKey: String): String {
        val sportsJson = runCatching { sportsDataService.fetchCricketSportKeysJson() }.getOrNull()
        val arr = sportsJson?.optJSONArray("sports") ?: return preferredKey
        if (arr.length() == 0) return preferredKey

        val keys = (0 until arr.length()).mapNotNull { idx ->
            arr.optJSONObject(idx)?.optString("key")?.takeIf { it.isNotBlank() }
        }
        return if (preferredKey in keys) preferredKey else keys.firstOrNull() ?: preferredKey
    }

    companion object {
        /**
         * Builds a lookup map of normalized team/selection name -> PitchEdge model win %
         * from the active fixture slate.
         */
        fun buildModelProbabilities(fixtures: List<FixtureOverview>): Map<String, Double> {
            val map = mutableMapOf<String, Double>()
            fixtures.forEach { fixture ->
                map[fixture.homeName.trim().lowercase(Locale.US)] = fixture.homeModelPct.toDouble()
                map[fixture.awayName.trim().lowercase(Locale.US)] = fixture.awayModelPct.toDouble()
            }
            return map
        }

        /**
         * Parses normalized Odds API JSON (from [LiveSportsDataService.fetchLiveMatchOddsJson])
         * into a flat list of [OddsSnapshot] entries.
         */
        fun parseSnapshots(
            oddsJson: JSONObject,
            sportKey: String,
            timestampMs: Long = System.currentTimeMillis()
        ): List<OddsSnapshot> {
            val events = oddsJson.optJSONArray("events") ?: return emptyList()
            val snapshots = mutableListOf<OddsSnapshot>()

            for (i in 0 until events.length()) {
                val event = events.optJSONObject(i) ?: continue
                val eventId = event.optString("eventId")
                val homeTeam = event.optString("homeTeam")
                val awayTeam = event.optString("awayTeam")
                if (eventId.isBlank() || homeTeam.isBlank() || awayTeam.isBlank()) continue

                val matchLabel = "$homeTeam vs $awayTeam"
                val probs = event.optJSONArray("marketProbabilities") ?: JSONArray()
                for (j in 0 until probs.length()) {
                    val p = probs.optJSONObject(j) ?: continue
                    val selection = p.optString("selection")
                    val odds = p.optDouble("bestBackOdds", 0.0)
                    val vigFreePct = p.optDouble("trueVigFreeMarketPercent", 0.0)
                    val bookmaker = p.optString("bestBookmaker", "Odds API")
                    if (selection.isNotBlank() && odds > 1.0 && vigFreePct > 0.0) {
                        snapshots.add(
                            OddsSnapshot(
                                eventId = eventId,
                                sportKey = sportKey,
                                matchLabel = matchLabel,
                                homeTeam = homeTeam,
                                awayTeam = awayTeam,
                                selection = selection,
                                odds = odds,
                                vigFreeImpliedPct = vigFreePct,
                                bookmaker = bookmaker,
                                timestampMs = timestampMs
                            )
                        )
                    }
                }
            }
            return snapshots
        }

        /**
         * Compares incoming snapshots against previous snapshots and emits [OddsShiftAlert]s
         * whenever the decimal odds shift meets or exceeds [shiftThresholdPct].
         */
        fun evaluateOddsSnapshots(
            previous: Map<String, OddsSnapshot>,
            incoming: List<OddsSnapshot>,
            modelProbabilitiesPct: Map<String, Double>,
            shiftThresholdPct: Double,
            minEvEdgePct: Double,
            nowMs: Long = System.currentTimeMillis()
        ): List<OddsShiftAlert> {
            val alerts = mutableListOf<OddsShiftAlert>()

            for (current in incoming) {
                val prev = previous[current.snapshotKey] ?: continue
                if (prev.odds <= 0.0) continue

                val oddsShiftPct = ((current.odds - prev.odds) / prev.odds) * 100.0
                if (abs(oddsShiftPct) < shiftThresholdPct) continue

                val normalizedSel = current.selection.trim().lowercase(Locale.US)
                val modelPct = modelProbabilitiesPct[normalizedSel] ?: prev.vigFreeImpliedPct
                val prevEvEdge = modelPct - prev.vigFreeImpliedPct
                val currentEvEdge = modelPct - current.vigFreeImpliedPct

                val roundedShift = Math.round(oddsShiftPct * 10.0) / 10.0
                val roundedEvEdge = Math.round(currentEvEdge * 10.0) / 10.0
                val isNewPositiveEv = currentEvEdge >= minEvEdgePct &&
                    (prevEvEdge < minEvEdgePct || current.odds > prev.odds)

                alerts.add(
                    OddsShiftAlert(
                        id = UUID.randomUUID().toString(),
                        eventId = current.eventId,
                        matchLabel = current.matchLabel,
                        selection = current.selection,
                        bookmaker = current.bookmaker,
                        previousOdds = prev.odds,
                        currentOdds = current.odds,
                        oddsShiftPct = roundedShift,
                        previousImpliedPct = prev.vigFreeImpliedPct,
                        currentImpliedPct = current.vigFreeImpliedPct,
                        modelPct = Math.round(modelPct * 10.0) / 10.0,
                        evEdgePct = roundedEvEdge,
                        isNewPositiveEv = isNewPositiveEv,
                        timestampMs = nowMs
                    )
                )
            }

            return alerts
        }
    }
}
