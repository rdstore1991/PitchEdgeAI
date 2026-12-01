package com.example

import com.example.data.LiveOddsMonitor
import com.example.model.OddsSnapshot
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LiveOddsMonitorTest {

    private fun snapshot(
        eventId: String = "evt_1",
        selection: String = "Dubai Capitals",
        odds: Double,
        vigFreePct: Double
    ) = OddsSnapshot(
        eventId = eventId,
        sportKey = "cricket_international_t20",
        matchLabel = "Dubai Capitals vs Desert Vipers",
        homeTeam = "Dubai Capitals",
        awayTeam = "Desert Vipers",
        selection = selection,
        odds = odds,
        vigFreeImpliedPct = vigFreePct,
        bookmaker = "Betfair",
        timestampMs = 1_000_000L
    )

    @Test
    fun evaluateOddsSnapshots_flagsShiftAboveThresholdAsNewPositiveEv() {
        val prev = snapshot(odds = 2.00, vigFreePct = 50.0)
        val curr = snapshot(odds = 2.25, vigFreePct = 44.4)
        val modelProbs = mapOf("dubai capitals" to 50.0)

        val alerts = LiveOddsMonitor.evaluateOddsSnapshots(
            previous = mapOf(prev.snapshotKey to prev),
            incoming = listOf(curr),
            modelProbabilitiesPct = modelProbs,
            shiftThresholdPct = 5.0,
            minEvEdgePct = 2.0,
            nowMs = 2_000_000L
        )

        assertEquals(1, alerts.size)
        val alert = alerts.first()
        assertEquals(12.5, alert.oddsShiftPct, 0.01)
        assertEquals(5.6, alert.evEdgePct, 0.01)
        assertTrue(alert.isNewPositiveEv)
    }

    @Test
    fun evaluateOddsSnapshots_ignoresMinorShiftBelowThreshold() {
        val prev = snapshot(odds = 2.00, vigFreePct = 50.0)
        val curr = snapshot(odds = 2.04, vigFreePct = 49.0)
        val modelProbs = mapOf("dubai capitals" to 52.0)

        val alerts = LiveOddsMonitor.evaluateOddsSnapshots(
            previous = mapOf(prev.snapshotKey to prev),
            incoming = listOf(curr),
            modelProbabilitiesPct = modelProbs,
            shiftThresholdPct = 5.0,
            minEvEdgePct = 2.0
        )

        assertTrue(alerts.isEmpty())
    }

    @Test
    fun evaluateOddsSnapshots_flagsNegativeEvShiftWithoutMarkingNewPositiveEv() {
        val prev = snapshot(odds = 2.10, vigFreePct = 47.6)
        val curr = snapshot(odds = 1.80, vigFreePct = 55.6)
        val modelProbs = mapOf("dubai capitals" to 50.0)

        val alerts = LiveOddsMonitor.evaluateOddsSnapshots(
            previous = mapOf(prev.snapshotKey to prev),
            incoming = listOf(curr),
            modelProbabilitiesPct = modelProbs,
            shiftThresholdPct = 5.0,
            minEvEdgePct = 2.0
        )

        assertEquals(1, alerts.size)
        val alert = alerts.first()
        assertTrue(alert.oddsShiftPct < -10.0)
        assertFalse(alert.isNewPositiveEv)
        assertTrue(alert.evEdgePct < 0.0)
    }

    @Test
    fun parseSnapshots_extractsEventsAndProbabilitiesFromOddsApiJson() {
        val json = JSONObject().apply {
            put(
                "events",
                JSONArray().apply {
                    put(
                        JSONObject().apply {
                            put("eventId", "match_99")
                            put("homeTeam", "Sydney Sixers")
                            put("awayTeam", "Brisbane Heat")
                            put(
                                "marketProbabilities",
                                JSONArray().apply {
                                    put(
                                        JSONObject().apply {
                                            put("selection", "Sydney Sixers")
                                            put("bestBackOdds", 1.97)
                                            put("bestBookmaker", "Betfair")
                                            put("trueVigFreeMarketPercent", 50.8)
                                        }
                                    )
                                }
                            )
                        }
                    )
                }
            )
        }

        val parsed = LiveOddsMonitor.parseSnapshots(json, "cricket_wbbl", 12345L)
        assertEquals(1, parsed.size)
        assertEquals("Sydney Sixers vs Brisbane Heat", parsed.first().matchLabel)
        assertEquals(1.97, parsed.first().odds, 0.001)
        assertEquals(50.8, parsed.first().vigFreeImpliedPct, 0.001)
    }
}
