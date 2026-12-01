package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.model.OddsMonitorConfig
import com.example.model.OddsMonitorState
import com.example.model.OddsShiftAlert
import com.example.ui.theme.LocalEdgeColors
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val SHIFT_THRESHOLD_OPTIONS = listOf(2.5, 5.0, 7.5, 10.0)

@Composable
fun LiveOddsMonitorCard(
    config: OddsMonitorConfig,
    monitorState: OddsMonitorState,
    onToggleMonitor: () -> Unit,
    onPollNow: () -> Unit,
    onSelectShiftThreshold: (Double) -> Unit,
    onDismissAlert: (String) -> Unit,
    onClearAlerts: () -> Unit,
    modifier: Modifier = Modifier
) {
    val edgeColors = LocalEdgeColors.current

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, edgeColors.cardBorder),
        modifier = modifier
            .fillMaxWidth()
            .testTag("live_odds_monitor_card")
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = Icons.Filled.NotificationsActive,
                        contentDescription = null,
                        tint = if (config.isEnabled) edgeColors.positiveEdge else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(18.dp)
                    )
                    Column {
                        Text(
                            text = "Live Odds Shift & +EV Monitor",
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        val statusText = buildString {
                            append(if (config.isEnabled) "Auto-polling (${config.pollIntervalSeconds}s)" else "Paused")
                            append(" • ${monitorState.trackedMarketsCount} markets")
                            monitorState.lastPollTimestampMs?.let { ts ->
                                val fmt = SimpleDateFormat("HH:mm:ss", Locale.US)
                                append(" • Last ${fmt.format(Date(ts))}")
                            }
                        }
                        Text(
                            text = statusText,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                Switch(
                    checked = config.isEnabled,
                    onCheckedChange = { onToggleMonitor() },
                    modifier = Modifier.testTag("odds_monitor_switch")
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Shift Trigger Threshold",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                FilledTonalButton(
                    onClick = onPollNow,
                    enabled = !monitorState.isPolling,
                    modifier = Modifier.testTag("odds_monitor_poll_now")
                ) {
                    Icon(
                        imageVector = Icons.Filled.Refresh,
                        contentDescription = "Poll Live Odds Now",
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(if (monitorState.isPolling) "Polling..." else "Poll Now")
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                SHIFT_THRESHOLD_OPTIONS.forEach { threshold ->
                    val selected = config.shiftThresholdPct == threshold
                    FilterChip(
                        selected = selected,
                        onClick = { onSelectShiftThreshold(threshold) },
                        label = {
                            Text(
                                text = "±${String.format(Locale.US, "%.1f%%", threshold)}",
                                style = MaterialTheme.typography.labelMedium
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = edgeColors.capitalsContainer,
                            selectedLabelColor = edgeColors.capitalsAccent
                        )
                    )
                }
            }

            monitorState.lastError?.let { errorMsg ->
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = errorMsg,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error
                )
            }

            if (monitorState.alerts.isNotEmpty()) {
                Spacer(modifier = Modifier.height(12.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Live Shift Alerts (${monitorState.alerts.size})",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    TextButton(onClick = onClearAlerts) {
                        Text("Clear All")
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    monitorState.alerts.take(5).forEach { alert ->
                        OddsShiftAlertRow(
                            alert = alert,
                            onDismiss = { onDismissAlert(alert.id) }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun OddsShiftAlertRow(
    alert: OddsShiftAlert,
    onDismiss: () -> Unit
) {
    val edgeColors = LocalEdgeColors.current
    val accent = if (alert.isNewPositiveEv) edgeColors.positiveEdge else edgeColors.capitalsAccent
    val container = if (alert.isNewPositiveEv) {
        edgeColors.positiveEdge.copy(alpha = 0.12f)
    } else {
        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)
    }

    Surface(
        shape = MaterialTheme.shapes.small,
        color = container,
        border = BorderStroke(1.dp, accent.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    StatusChip(
                        text = if (alert.isNewPositiveEv) {
                            "NEW +EV ${String.format(Locale.US, "+%.1f%%", alert.evEdgePct)}"
                        } else {
                            "SHIFT ${String.format(Locale.US, "%+.1f%%", alert.oddsShiftPct)}"
                        },
                        containerColor = accent.copy(alpha = 0.2f),
                        contentColor = accent
                    )
                    Text(
                        text = alert.selection,
                        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                        color = MaterialTheme.colorScheme.onSurface
                    )
                }
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "${alert.matchLabel} • ${alert.bookmaker}: ${
                        String.format(Locale.US, "%.2f", alert.previousOdds)
                    } → ${
                        String.format(Locale.US, "%.2f", alert.currentOdds)
                    } (${String.format(Locale.US, "%+.1f%%", alert.oddsShiftPct)})",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Text(
                    text = "Model ${String.format(Locale.US, "%.1f%%", alert.modelPct)} vs Implied ${
                        String.format(Locale.US, "%.1f%%", alert.currentImpliedPct)
                    }",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            IconButton(onClick = onDismiss) {
                Icon(
                    imageVector = Icons.Filled.Close,
                    contentDescription = "Dismiss Alert",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(16.dp)
                )
            }
        }
    }
}
