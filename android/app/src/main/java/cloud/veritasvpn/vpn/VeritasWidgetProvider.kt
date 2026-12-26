package cloud.veritasvpn.vpn

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import cloud.veritasvpn.MainActivity
import cloud.veritasvpn.R

/**
 * Home-screen widget: live VPN status, server location, weekly Shield count,
 * and one Connect / Disconnect button (zero-cost features plan, items 2 and 3).
 *
 * The button follows [TileDecisions], the same rules as the Quick Settings tile.
 * When sign-in, VPN consent, or the kill switch is missing, the tap opens the
 * app, which runs the normal connect gates.
 */
class VeritasWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        for (id in appWidgetIds) {
            runCatching { appWidgetManager.updateAppWidget(id, buildViews(context)) }
        }
    }

    companion object {

        fun refreshAll(context: Context) {
            val app = context.applicationContext
            val manager = AppWidgetManager.getInstance(app) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(app, VeritasWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val views = buildViews(app)
            for (id in ids) runCatching { manager.updateAppWidget(id, views) }
        }

        private fun killSwitchOn(context: Context): Boolean = runCatching {
            val service = VeritasVpnService.readServiceLockdown()
            VpnKillSwitch.lockdownFromSources(
                settingsOn = VpnKillSwitch.isLockdownEnabled(context, allowPrepare = false),
                serviceAlwaysOn = service?.first,
                serviceLockdown = service?.second,
            )
        }.getOrDefault(false)

        private fun buildViews(context: Context): RemoteViews {
            val signedIn = WifiAutoConnect.signedIn(context)
            val model = WidgetState.model(
                sessionActive = VeritasVpnService.autoConnectSessionActive(),
                signedIn = signedIn,
                vpnConsentGranted = WifiAutoConnect.vpnConsentGranted(context),
                killSwitchOn = killSwitchOn(context),
                weeklyAdsAndTrackers = WidgetShieldStore.read(context),
                lockdown = runCatching { LockdownStateStore.read(context) }
                    .getOrDefault(LockdownDisconnect.State.UNKNOWN),
            )
            val views = RemoteViews(context.packageName, R.layout.veritas_widget)
            views.setTextViewText(
                R.id.widget_status,
                context.getString(
                    when (model.status) {
                        WidgetState.Status.CONNECTED -> R.string.widget_status_connected
                        WidgetState.Status.DISCONNECTED -> R.string.widget_status_disconnected
                        WidgetState.Status.SIGNED_OUT -> R.string.widget_status_signed_out
                    },
                ),
            )
            if (model.showLockdownPaused) {
                // Disconnected under "Block connections without VPN": say why internet is paused.
                views.setViewVisibility(R.id.widget_location, View.VISIBLE)
                views.setTextViewText(R.id.widget_location, context.getString(R.string.widget_lockdown_paused))
            } else {
                views.setViewVisibility(R.id.widget_location, if (model.showLocation) View.VISIBLE else View.GONE)
                views.setTextViewText(R.id.widget_location, context.getString(R.string.widget_location))
            }
            val weekly = model.weeklyBlocked
            if (weekly == null) {
                views.setViewVisibility(R.id.widget_weekly, View.GONE)
            } else {
                views.setViewVisibility(R.id.widget_weekly, View.VISIBLE)
                views.setTextViewText(R.id.widget_weekly, weeklyText(context, weekly))
            }
            views.setTextViewText(
                R.id.widget_action,
                context.getString(
                    when (model.action) {
                        WidgetState.Action.CONNECT -> R.string.widget_action_connect
                        WidgetState.Action.DISCONNECT -> R.string.widget_action_disconnect
                        WidgetState.Action.OPEN_APP -> R.string.widget_action_open
                    },
                ),
            )
            val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            val tap = PendingIntent.getActivity(
                context,
                1,
                Intent(context, WidgetTapActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION),
                flags,
            )
            views.setOnClickPendingIntent(R.id.widget_action, tap)
            val open = PendingIntent.getActivity(
                context,
                2,
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                flags,
            )
            views.setOnClickPendingIntent(R.id.widget_root, open)
            return views
        }

        fun weeklyText(context: Context, weekly: Long): String {
            val n = weekly.coerceAtLeast(0)
            return if (n == 1L) context.getString(R.string.shield_weekly_blocked_one)
            else context.getString(R.string.shield_weekly_blocked, n)
        }
    }
}
