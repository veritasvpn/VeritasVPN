package cloud.veritasvpn.vpn

import android.content.Context

/**
 * Reads the current Always-on lockdown state for the disconnect UX and keeps
 * the last proven value so a later unreadable read (hidden Always-on package
 * with no live service) can still explain paused internet. Never calls
 * [android.net.VpnService.prepare].
 */
object LockdownStateStore {
    private const val PREFS = "veritas_lockdown_state"
    private const val KEY_LAST = "last_known_lockdown"

    fun lastKnown(context: Context): Boolean? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!prefs.contains(KEY_LAST)) return null
        return prefs.getBoolean(KEY_LAST, false)
    }

    private fun save(context: Context, value: Boolean?) {
        val edit = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (value == null) edit.remove(KEY_LAST) else edit.putBoolean(KEY_LAST, value)
        edit.apply()
    }

    fun read(context: Context): LockdownDisconnect.State {
        val app = context.applicationContext
        val service = runCatching { VeritasVpnService.readServiceLockdown() }.getOrNull()
        // While this app holds a VPN interface it is the prepared VPN, so a
        // hidden Always-on package plus lockdown=1 is this app.
        val held = runCatching { VeritasVpnService.interfaceHeld() }.getOrDefault(false) ||
            runCatching { VeritasVpnService.autoConnectSessionActive() }.getOrDefault(false)
        val settings = runCatching {
            VpnKillSwitch.readSight(app, vpnPrepared = held, allowPrepare = false)
        }.getOrNull()
        val previous = lastKnown(app)
        val state = LockdownDisconnect.resolve(
            settings = settings,
            serviceAlwaysOn = service?.first,
            serviceLockdown = service?.second,
            lastKnown = previous,
        )
        val next = LockdownDisconnect.remember(state, previous)
        if (next != previous) save(app, next)
        return state
    }
}
