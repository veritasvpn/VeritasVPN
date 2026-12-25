package cloud.veritasvpn.vpn

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import cloud.veritasvpn.MainActivity

/**
 * Invisible trampoline for the home-screen widget button. Starting from an
 * activity keeps the tap a foreground user action, so the connect request and
 * opening the app are allowed on Android 12+.
 *
 * Uses the same [TileDecisions] rules as the Quick Settings tile.
 */
class WidgetTapActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val tap = TileDecisions.tap(
            sessionActive = VeritasVpnService.autoConnectSessionActive(),
            transitionRunning = false,
            signedIn = WifiAutoConnect.signedIn(this),
            vpnConsentGranted = WifiAutoConnect.vpnConsentGranted(this),
            killSwitchOn = killSwitchOn(),
        )
        when (tap) {
            TileDecisions.Tap.DISCONNECT -> {
                VeritasVpnService.markSessionEnded()
                WifiAutoConnectMonitor.onUserDisconnect(this)
                runCatching {
                    startService(
                        Intent(this, VeritasVpnService::class.java).apply {
                            action = VeritasVpnService.ACTION_DISCONNECT
                        },
                    )
                }.onFailure { Log.w(TAG, "widget disconnect failed: " + it.javaClass.simpleName) }
            }
            TileDecisions.Tap.CONNECT -> {
                val started = runCatching {
                    val service = Intent(this, VeritasVpnService::class.java).apply {
                        action = VeritasVpnService.ACTION_TILE_CONNECT
                    }
                    if (Build.VERSION.SDK_INT >= 26) startForegroundService(service) else startService(service)
                }.isSuccess
                if (!started) openApp()
            }
            TileDecisions.Tap.OPEN_APP, TileDecisions.Tap.IGNORE -> openApp()
        }
        SurfaceRefresh.refresh(this)
        finish()
    }

    private fun killSwitchOn(): Boolean = runCatching {
        val service = VeritasVpnService.readServiceLockdown()
        VpnKillSwitch.lockdownFromSources(
            settingsOn = VpnKillSwitch.isLockdownEnabled(this, allowPrepare = false),
            serviceAlwaysOn = service?.first,
            serviceLockdown = service?.second,
        )
    }.getOrDefault(false)

    private fun openApp() {
        runCatching {
            startActivity(
                Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }.onFailure { Log.w(TAG, "widget open app failed: " + it.javaClass.simpleName) }
    }

    private companion object {
        const val TAG = "VeritasVPN"
    }
}
