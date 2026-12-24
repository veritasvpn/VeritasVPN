package cloud.veritasvpn.vpn

import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.util.Log
import cloud.veritasvpn.MainActivity
import cloud.veritasvpn.R

/**
 * Optional Quick Settings tile: one tap connects or disconnects VeritasVPN.
 *
 * The tile never shows UI of its own. When a connect needs the app (signed
 * out, VPN consent missing, or Always-on VPN / Block connections without VPN
 * off), the tap opens MainActivity, which runs the normal connect gates.
 */
class VeritasTileService : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        render()
    }

    override fun onClick() {
        super.onClick()
        val active = VeritasVpnService.autoConnectSessionActive()
        val tap = TileDecisions.tap(
            sessionActive = active,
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
                }.onFailure { Log.w(TAG, "tile disconnect failed: ${it.javaClass.simpleName}") }
                render(forceInactive = true)
            }
            TileDecisions.Tap.CONNECT -> {
                val started = runCatching {
                    startForegroundService(
                        Intent(this, VeritasVpnService::class.java).apply {
                            action = VeritasVpnService.ACTION_TILE_CONNECT
                        },
                    )
                }.isSuccess
                if (!started) openApp()
            }
            TileDecisions.Tap.OPEN_APP -> openApp()
            TileDecisions.Tap.IGNORE -> Unit
        }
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
        val intent = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        runCatching {
            if (Build.VERSION.SDK_INT >= 34) {
                startActivityAndCollapse(
                    PendingIntent.getActivity(
                        this,
                        0,
                        intent,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                    ),
                )
            } else {
                @Suppress("DEPRECATION")
                startActivityAndCollapse(intent)
            }
        }.onFailure { Log.w(TAG, "tile open app failed: ${it.javaClass.simpleName}") }
    }

    private fun render(forceInactive: Boolean = false) {
        val tile = qsTile ?: return
        val active = !forceInactive && VeritasVpnService.autoConnectSessionActive()
        val look = TileDecisions.look(active, WifiAutoConnect.signedIn(this))
        tile.state = when (look) {
            TileDecisions.Look.ACTIVE -> Tile.STATE_ACTIVE
            TileDecisions.Look.INACTIVE -> Tile.STATE_INACTIVE
            TileDecisions.Look.UNAVAILABLE -> Tile.STATE_UNAVAILABLE
        }
        tile.label = getString(R.string.tile_label)
        tile.icon = Icon.createWithResource(this, R.drawable.ic_stat_veritas)
        if (Build.VERSION.SDK_INT >= 29) {
            tile.subtitle = getString(
                if (active) R.string.tile_state_connected else R.string.tile_state_disconnected,
            )
        }
        runCatching { tile.updateTile() }
    }

    private companion object {
        const val TAG = "VeritasVPN"
    }
}
