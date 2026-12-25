package cloud.veritasvpn.vpn

import android.content.ComponentName
import android.content.Context
import android.service.quicksettings.TileService

/**
 * Pushes VPN state and weekly Shield changes to the Quick Settings tile and
 * the home-screen widget so both stay live (zero-cost features plan, item 2).
 */
object SurfaceRefresh {
    fun refresh(context: Context) {
        val app = context.applicationContext
        runCatching {
            TileService.requestListeningState(app, ComponentName(app, VeritasTileService::class.java))
        }
        runCatching { VeritasWidgetProvider.refreshAll(app) }
    }
}
