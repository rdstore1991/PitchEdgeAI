package com.example.model

/**
 * Point-in-time snapshot of a live betting market outcome from The Odds API.
 */
data class OddsSnapshot(
    val eventId: String,
    val sportKey: String,
    val matchLabel: String,
    val homeTeam: String,
    val awayTeam: String,
    val selection: String,
    val odds: Double,
    val vigFreeImpliedPct: Double,
    val bookmaker: String,
    val timestampMs: Long
) {
    val snapshotKey: String get() = "$eventId|$selection"
}

/**
 * Alert emitted when real-time odds shift beyond the configured percentage threshold
 * or unlock a new +EV opportunity against the PitchEdge model.
 */
data class OddsShiftAlert(
    val id: String,
    val eventId: String,
    val matchLabel: String,
    val selection: String,
    val bookmaker: String,
    val previousOdds: Double,
    val currentOdds: Double,
    val oddsShiftPct: Double,
    val previousImpliedPct: Double,
    val currentImpliedPct: Double,
    val modelPct: Double,
    val evEdgePct: Double,
    val isNewPositiveEv: Boolean,
    val timestampMs: Long,
    val isUnread: Boolean = true
)

/**
 * Configuration for automated live odds polling and shift detection.
 */
data class OddsMonitorConfig(
    val isEnabled: Boolean = false,
    val sportKey: String = "cricket_international_t20",
    val pollIntervalSeconds: Long = 35L,
    val shiftThresholdPct: Double = 5.0,
    val minEvEdgePct: Double = 2.0
)

/**
 * Observable state of the live odds monitor.
 */
data class OddsMonitorState(
    val isPolling: Boolean = false,
    val lastPollTimestampMs: Long? = null,
    val activeSportKey: String = "cricket_international_t20",
    val trackedMarketsCount: Int = 0,
    val latestSnapshots: Map<String, OddsSnapshot> = emptyMap(),
    val alerts: List<OddsShiftAlert> = emptyList(),
    val lastError: String? = null
) {
    val unreadPositiveEvCount: Int
        get() = alerts.count { it.isUnread && it.isNewPositiveEv }
}
