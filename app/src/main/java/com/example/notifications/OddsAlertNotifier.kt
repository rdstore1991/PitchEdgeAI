package com.example.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.example.MainActivity
import com.example.R
import com.example.model.OddsShiftAlert
import java.util.Locale

private const val CHANNEL_ID = "pitchedge_ev_alerts"
private const val CHANNEL_NAME = "Live +EV Odds Alerts"
private const val CHANNEL_DESC = "Notifies when live sportsbook odds shift to create a +EV edge."

/**
 * Posts Android system notifications when [com.example.data.LiveOddsMonitor]
 * detects a new +EV opportunity during a live match.
 */
class OddsAlertNotifier(private val context: Context) {

    init {
        createChannelIfNeeded()
    }

    fun hasNotificationPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    fun notifyNewPositiveEv(alert: OddsShiftAlert) {
        if (!hasNotificationPermission()) return

        val openAppIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            alert.id.hashCode(),
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val shiftSign = if (alert.oddsShiftPct >= 0) "+" else ""
        val title = "+EV Alert: ${alert.selection} (${String.format(Locale.US, "+%.1f%%", alert.evEdgePct)} EV)"
        val body = "${alert.matchLabel} • ${alert.bookmaker}: ${
            String.format(Locale.US, "%.2f", alert.previousOdds)
        } → ${
            String.format(Locale.US, "%.2f", alert.currentOdds)
        } ($shiftSign${String.format(Locale.US, "%.1f%%", alert.oddsShiftPct)})"

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        runCatching {
            NotificationManagerCompat.from(context).notify(alert.id.hashCode(), notification)
        }
    }

    private fun createChannelIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = CHANNEL_DESC
            }
            val manager = context.getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }
    }
}
