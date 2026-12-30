package cloud.veritasvpn.vpn

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import cloud.veritasvpn.MainActivity
import cloud.veritasvpn.R

/**
 * Pure decision logic for the optional Wi-Fi reminder notification.
 *
 * Hard rule: this reminder ONLY decides whether to show a notification. It
 * never connects, disconnects, or switches Direct/Stealth or networks.
 * It does not read SSIDs and does not request location permission.
 */
object WifiReminder {

    private const val PREFS_NAME = "veritas_wifi_reminder"
    private const val KEY_ENABLED = "enabled"
    const val SETTLE_DELAY_MS = 1_500L
    const val CHANNEL_ID = "veritas_wifi_reminder"
    const val NOTIFICATION_ID = 3

    enum class Decision {
        SHOW,
        SKIP_DISABLED,
        SKIP_CONNECTED,
        SKIP_NO_WIFI,
        SKIP_ALREADY_SHOWN,
    }

    fun enabled(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_ENABLED, false)

    fun setEnabled(context: Context, value: Boolean) {
        val app = context.applicationContext
        app.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, value)
            .apply()
        if (value) {
            WifiReminderMonitor.onEnabled(app)
        } else {
            WifiReminderMonitor.onDisabled(app)
        }
    }

    fun decide(
        enabled: Boolean,
        vpnConnectedOrConnecting: Boolean,
        activeWifiHandles: Set<Long>,
        alreadyNotifiedHandles: Set<Long>,
    ): Decision {
        if (!enabled) return Decision.SKIP_DISABLED
        if (vpnConnectedOrConnecting) return Decision.SKIP_CONNECTED
        if (activeWifiHandles.isEmpty()) return Decision.SKIP_NO_WIFI
        if (activeWifiHandles.all { it in alreadyNotifiedHandles }) return Decision.SKIP_ALREADY_SHOWN
        return Decision.SHOW
    }
}

/**
 * Read-only Wi-Fi join watcher for [WifiReminder]. Completely separate from
 * any connect path: tapping the notification simply opens [MainActivity].
 */
object WifiReminderMonitor {
    private const val TAG = "WifiReminderMonitor"

    private val lock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val activeWifi = HashSet<Long>()
    private val notifiedHandles = HashSet<Long>()
    private var appContext: Context? = null
    private var registered = false

    private val evaluateRunnable = Runnable { evaluate() }

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            synchronized(lock) {
                activeWifi.add(network.networkHandle)
            }
            scheduleEvaluate()
        }

        override fun onLost(network: Network) {
            val handle = network.networkHandle
            synchronized(lock) {
                activeWifi.remove(handle)
                notifiedHandles.remove(handle)
            }
        }
    }

    fun onServiceCreated(context: Context) {
        val app = context.applicationContext
        synchronized(lock) {
            appContext = app
            // Seed currently attached Wi-Fi handles so opening the service
            // on an already-joined Wi-Fi does not immediately spam a notice.
            notifiedHandles.addAll(currentWifiHandles(app))
        }
        if (WifiReminder.enabled(app)) {
            register(app)
        }
    }

    fun onEnabled(context: Context) {
        val app = context.applicationContext
        synchronized(lock) {
            appContext = app
            // Don't fire immediately for the Wi-Fi network the user is already
            // on while toggling the switch in Settings.
            notifiedHandles.addAll(currentWifiHandles(app))
        }
        register(app)
    }

    fun onDisabled(context: Context) {
        val app = context.applicationContext
        mainHandler.removeCallbacks(evaluateRunnable)
        unregister(app)
        cancelNotification(app)
    }

    fun onVpnConnected(context: Context) {
        cancelNotification(context.applicationContext)
    }

    fun onServiceDestroyed() {
        mainHandler.removeCallbacks(evaluateRunnable)
        val app = synchronized(lock) {
            val ctx = appContext
            appContext = null
            ctx
        }
        if (app != null) unregister(app)
    }

    private fun register(app: Context) {
        synchronized(lock) {
            if (registered) return
            val request = NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build()
            runCatching {
                app.getSystemService(ConnectivityManager::class.java)
                    .registerNetworkCallback(request, callback)
                registered = true
            }.onFailure { error ->
                Log.w(TAG, "wifi reminder watch failed: ${error.javaClass.simpleName}")
            }
        }
    }

    private fun unregister(app: Context) {
        synchronized(lock) {
            if (!registered) return
            runCatching {
                app.getSystemService(ConnectivityManager::class.java)
                    .unregisterNetworkCallback(callback)
            }
            registered = false
            activeWifi.clear()
            notifiedHandles.clear()
        }
    }

    private fun currentWifiHandles(context: Context): Set<Long> {
        val direct = runCatching {
            val cm = context.getSystemService(ConnectivityManager::class.java)
            @Suppress("DEPRECATION")
            cm.allNetworks.mapNotNull { network ->
                val caps = cm.getNetworkCapabilities(network) ?: return@mapNotNull null
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                    !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                ) {
                    network.networkHandle
                } else {
                    null
                }
            }.toSet()
        }.getOrDefault(emptySet())
        val tracked = synchronized(lock) { activeWifi.toSet() }
        return direct + tracked
    }

    private fun scheduleEvaluate() {
        mainHandler.removeCallbacks(evaluateRunnable)
        mainHandler.postDelayed(evaluateRunnable, WifiReminder.SETTLE_DELAY_MS)
    }

    private fun evaluate() {
        val app = synchronized(lock) { appContext } ?: return
        val wifiHandles = currentWifiHandles(app)
        val alreadyNotified = synchronized(lock) { notifiedHandles.toSet() }
        val vpnBusy = VeritasVpnService.isSessionIntendedForReminder()
        val decision = WifiReminder.decide(
            enabled = WifiReminder.enabled(app),
            vpnConnectedOrConnecting = vpnBusy,
            activeWifiHandles = wifiHandles,
            alreadyNotifiedHandles = alreadyNotified,
        )
        if (decision != WifiReminder.Decision.SHOW) return

        synchronized(lock) {
            notifiedHandles.addAll(wifiHandles)
        }
        postReminderNotification(app)
    }

    private fun postReminderNotification(app: Context) {
        runCatching {
            if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) return
            val openAppIntent = Intent(app, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val pendingIntent = PendingIntent.getActivity(
                app,
                WifiReminder.NOTIFICATION_ID,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(app, WifiReminder.CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_veritas)
                .setContentTitle(app.getString(R.string.wifi_reminder_notif_title))
                .setContentText(app.getString(R.string.wifi_reminder_notif_body))
                .setStyle(
                    NotificationCompat.BigTextStyle()
                        .bigText(app.getString(R.string.wifi_reminder_notif_body)),
                )
                .setContentIntent(pendingIntent)
                .addAction(0, app.getString(R.string.wifi_reminder_notif_action), pendingIntent)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build()
            app.getSystemService(NotificationManager::class.java)
                .notify(WifiReminder.NOTIFICATION_ID, notification)
        }.onFailure { error ->
            Log.i(TAG, "wifi reminder notification not posted: ${error.javaClass.simpleName}")
        }
    }

    private fun cancelNotification(app: Context) {
        runCatching {
            app.getSystemService(NotificationManager::class.java)
                .cancel(WifiReminder.NOTIFICATION_ID)
        }
    }
}
