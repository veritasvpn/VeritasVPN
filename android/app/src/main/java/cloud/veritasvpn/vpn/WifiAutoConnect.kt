package cloud.veritasvpn.vpn

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.VpnService
import android.os.Handler
import android.os.Looper
import android.util.Log
import cloud.veritasvpn.auth.AuthRepository
import cloud.veritasvpn.secure.SecurePrefs

/**
 * Wi-Fi auto-connect decisions, kept free of Android types so they are unit tested.
 *
 * Locked-in behavior: reconnect on any new Wi-Fi network even after the user
 * tapped Disconnect. Disconnect clears the sticky session, so this never reads
 * the saved session. Instead it remembers the Wi-Fi networks that were up when
 * the user disconnected (by Android network handle, no SSID, no location). Those
 * networks never trigger auto-connect while they stay connected. A Wi-Fi network
 * with a different handle, or the same place joined again after leaving it
 * (Android gives the rejoined network a new handle), is a new Wi-Fi network.
 */
object WifiAutoConnect {
    private const val TAG = "VeritasVPN"
    private const val PREFS = "veritas_vpn_settings"
    private const val KEY_ENABLED = "wifi_auto_connect"
    private const val KEY_SUPPRESSED = "wifi_auto_connect_suppressed"
    private const val KEY_LAST_CONNECT = "wifi_auto_connect_last_connect"
    private const val SEP = ","

    /** Short pause after a Wi-Fi network shows up, so a flapping link settles. */
    const val SETTLE_DELAY_MS = 1_500L

    enum class Decision {
        /** Start the tunnel on the saved server and transport preference. */
        CONNECT,
        SKIP_DISABLED,
        SKIP_SIGNED_OUT,
        SKIP_NO_VPN_CONSENT,
        SKIP_KILL_SWITCH_OFF,
        SKIP_ALREADY_ACTIVE,
        SKIP_NO_WIFI,
        /** The Wi-Fi the user disconnected on is still connected. */
        SKIP_SAME_WIFI_AFTER_DISCONNECT,
        /** This Wi-Fi network already got its one auto-connect attempt. */
        SKIP_ALREADY_ATTEMPTED,
    }

    data class Input(
        val enabled: Boolean,
        val signedIn: Boolean,
        val vpnConsentGranted: Boolean,
        val killSwitchOn: Boolean,
        val sessionActive: Boolean,
        /** Handles of Wi-Fi networks that are connected and have internet now. */
        val wifiHandles: Set<Long>,
        /** Handles remembered at the user's Disconnect that are still connected. */
        val suppressedHandles: Set<Long>,
        /** Wi-Fi handle that last started an auto-connect, if it is still connected. */
        val lastAutoConnectHandle: Long?,
    )

    fun decide(input: Input): Decision {
        if (!input.enabled) return Decision.SKIP_DISABLED
        if (!input.signedIn) return Decision.SKIP_SIGNED_OUT
        if (!input.vpnConsentGranted) return Decision.SKIP_NO_VPN_CONSENT
        if (input.sessionActive) return Decision.SKIP_ALREADY_ACTIVE
        if (input.wifiHandles.isEmpty()) return Decision.SKIP_NO_WIFI
        val candidates = input.wifiHandles - input.suppressedHandles
        if (candidates.isEmpty()) return Decision.SKIP_SAME_WIFI_AFTER_DISCONNECT
        if (!input.killSwitchOn) return Decision.SKIP_KILL_SWITCH_OFF
        if (input.lastAutoConnectHandle != null &&
            candidates.all { it == input.lastAutoConnectHandle }
        ) {
            return Decision.SKIP_ALREADY_ATTEMPTED
        }
        return Decision.CONNECT
    }

    /** The Wi-Fi handle an auto-connect attempt is attributed to. */
    fun attemptHandle(wifiHandles: Set<Long>, suppressedHandles: Set<Long>): Long? =
        (wifiHandles - suppressedHandles).minOrNull()

    /**
     * Wi-Fi networks remembered at Disconnect, minus the ones that have since
     * disconnected. A network that left and came back has a new handle.
     */
    fun stillSuppressed(remembered: Set<Long>, connectedWifi: Set<Long>): Set<Long> =
        remembered intersect connectedWifi

    /**
     * Transport for an auto-connect. Always the saved preference: auto-connect
     * never moves the user between Direct (UDP) and Stealth.
     */
    fun transportForAutoConnect(saved: StealthMode): String = saved.stored()

    fun encodeHandles(handles: Set<Long>): String =
        handles.sorted().joinToString(SEP)

    fun decodeHandles(raw: String?): Set<Long> =
        raw.orEmpty().split(SEP).mapNotNull { it.trim().toLongOrNull() }.toSet()

    private fun prefs(context: Context) = SecurePrefs.open(context.applicationContext, PREFS)

    fun enabled(context: Context): Boolean =
        runCatching { prefs(context).getBoolean(KEY_ENABLED, false) }.getOrDefault(false)

    fun setEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
        if (!enabled) {
            prefs(context).edit().remove(KEY_LAST_CONNECT).apply()
        }
        WifiAutoConnectMonitor.onSettingChanged(context.applicationContext)
    }

    fun rememberedDisconnectWifi(context: Context): Set<Long> =
        runCatching { decodeHandles(prefs(context).getString(KEY_SUPPRESSED, null)) }.getOrDefault(emptySet())

    fun setRememberedDisconnectWifi(context: Context, handles: Set<Long>) {
        prefs(context).edit().putString(KEY_SUPPRESSED, encodeHandles(handles)).apply()
    }

    fun lastAutoConnectHandle(context: Context): Long? =
        runCatching {
            val p = prefs(context)
            if (p.contains(KEY_LAST_CONNECT)) p.getLong(KEY_LAST_CONNECT, 0L) else null
        }.getOrNull()

    fun setLastAutoConnectHandle(context: Context, handle: Long?) {
        prefs(context).edit().apply {
            if (handle == null) remove(KEY_LAST_CONNECT) else putLong(KEY_LAST_CONNECT, handle)
        }.apply()
    }

    /** Signed in when a refresh token or access token is stored. Never refreshes here. */
    fun signedIn(context: Context): Boolean = runCatching {
        val repo = AuthRepository(context.applicationContext)
        !repo.getRefreshToken().isNullOrBlank() || !repo.getAccessToken().isNullOrBlank()
    }.getOrDefault(false)

    /** Read-only consent check. prepare() shows nothing; it only returns the consent intent. */
    fun vpnConsentGranted(context: Context): Boolean =
        runCatching { VpnService.prepare(context.applicationContext) == null }.getOrDefault(false)

    fun logDecision(decision: Decision) {
        Log.i(TAG, "wifi auto-connect: ${decision.name.lowercase()}")
    }
}

/**
 * Watches Wi-Fi networks for [WifiAutoConnect]. Runs in the app process and only
 * while the VPN service exists, which after Disconnect is kept while lockdown
 * holds the interface or Wi-Fi auto-connect is on.
 *
 * Uses the network handle only. It never reads the SSID or BSSID, so no
 * location permission is needed.
 */
object WifiAutoConnectMonitor {
    private const val TAG = "VeritasVPN"
    private val lock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var registered = false
    private var appContext: Context? = null

    /** Wi-Fi networks that are up, with whether each reports internet. */
    private val wifi = HashMap<Long, Boolean>()

    /** Wi-Fi remembered at Disconnect that is still up. */
    private var suppressed = HashSet<Long>()

    private val evaluateRunnable = Runnable { evaluate() }

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            synchronized(lock) { wifi.putIfAbsent(network.networkHandle, false) }
        }

        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
            val isWifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            val internet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            synchronized(lock) {
                if (isWifi) wifi[network.networkHandle] = internet else wifi.remove(network.networkHandle)
            }
            scheduleEvaluate()
        }

        override fun onLost(network: Network) {
            synchronized(lock) {
                wifi.remove(network.networkHandle)
                suppressed.remove(network.networkHandle)
            }
            val context = appContext
            if (context != null) {
                val remembered = WifiAutoConnect.rememberedDisconnectWifi(context)
                if (network.networkHandle in remembered) {
                    WifiAutoConnect.setRememberedDisconnectWifi(context, remembered - network.networkHandle)
                }
                if (WifiAutoConnect.lastAutoConnectHandle(context) == network.networkHandle) {
                    WifiAutoConnect.setLastAutoConnectHandle(context, null)
                }
            }
            scheduleEvaluate()
        }
    }

    private fun connectivity(context: Context): ConnectivityManager =
        context.applicationContext.getSystemService(ConnectivityManager::class.java)

    /** Called from the VPN service's onCreate. */
    fun onServiceCreated(context: Context) {
        val app = context.applicationContext
        appContext = app
        synchronized(lock) {
            suppressed = HashSet(WifiAutoConnect.rememberedDisconnectWifi(app))
        }
        register(app)
    }

    fun onServiceDestroyed() {
        val app = appContext ?: return
        synchronized(lock) {
            if (!registered) return
            runCatching { connectivity(app).unregisterNetworkCallback(callback) }
            registered = false
            wifi.clear()
        }
    }

    fun onSettingChanged(context: Context) {
        appContext = context.applicationContext
        scheduleEvaluate()
    }

    /** A manual or auto connect starts a session; the remembered Disconnect no longer applies. */
    fun onSessionStarted(context: Context) {
        synchronized(lock) { suppressed.clear() }
        WifiAutoConnect.setRememberedDisconnectWifi(context, emptySet())
    }

    /**
     * The user disconnected. Remember every Wi-Fi network that is up right now
     * so none of them reconnects the VPN until it disconnects.
     */
    fun onUserDisconnect(context: Context) {
        val app = context.applicationContext
        appContext = app
        val current = currentWifiHandles(app)
        synchronized(lock) { suppressed = HashSet(current) }
        WifiAutoConnect.setRememberedDisconnectWifi(app, current)
        WifiAutoConnect.setLastAutoConnectHandle(app, null)
        mainHandler.removeCallbacks(evaluateRunnable)
    }

    private fun register(app: Context) {
        synchronized(lock) {
            if (registered) return
            val request = NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build()
            runCatching {
                connectivity(app).registerNetworkCallback(request, callback)
                registered = true
            }.onFailure { error ->
                Log.w(TAG, "wifi auto-connect watch failed: ${error.javaClass.simpleName}")
            }
        }
    }

    /** Wi-Fi networks that are up now, from the callback and a direct read. */
    fun currentWifiHandles(context: Context): Set<Long> {
        val direct = runCatching {
            val cm = connectivity(context)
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
        val tracked = synchronized(lock) { wifi.keys.toSet() }
        return direct + tracked
    }

    private fun scheduleEvaluate() {
        mainHandler.removeCallbacks(evaluateRunnable)
        mainHandler.postDelayed(evaluateRunnable, WifiAutoConnect.SETTLE_DELAY_MS)
    }

    private fun evaluate() {
        val app = appContext ?: return
        if (!VeritasVpnService.autoConnectHostAlive()) return
        val (connectedWifi, remembered) = synchronized(lock) {
            wifi.filterValues { it }.keys.toSet() to suppressed.toSet()
        }
        val last = WifiAutoConnect.lastAutoConnectHandle(app)
        val decision = WifiAutoConnect.decide(
            WifiAutoConnect.Input(
                enabled = WifiAutoConnect.enabled(app),
                signedIn = WifiAutoConnect.signedIn(app),
                vpnConsentGranted = WifiAutoConnect.vpnConsentGranted(app),
                killSwitchOn = killSwitchOn(app),
                sessionActive = VeritasVpnService.autoConnectSessionActive(),
                wifiHandles = connectedWifi,
                suppressedHandles = WifiAutoConnect.stillSuppressed(remembered, currentWifiHandles(app)),
                lastAutoConnectHandle = last?.takeIf { it in currentWifiHandles(app) },
            ),
        )
        if (decision != WifiAutoConnect.Decision.CONNECT) {
            if (decision != WifiAutoConnect.Decision.SKIP_DISABLED &&
                decision != WifiAutoConnect.Decision.SKIP_NO_WIFI
            ) {
                WifiAutoConnect.logDecision(decision)
            }
            return
        }
        WifiAutoConnect.logDecision(decision)
        WifiAutoConnect.setLastAutoConnectHandle(
            app,
            WifiAutoConnect.attemptHandle(connectedWifi, remembered),
        )
        VeritasVpnService.requestWifiAutoConnect(app)
    }

    private fun killSwitchOn(app: Context): Boolean = runCatching {
        val service = VeritasVpnService.readServiceLockdown()
        VpnKillSwitch.lockdownFromSources(
            settingsOn = VpnKillSwitch.isLockdownEnabled(app, allowPrepare = false),
            serviceAlwaysOn = service?.first,
            serviceLockdown = service?.second,
        )
    }.getOrDefault(false)
}
