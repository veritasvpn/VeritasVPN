package cloud.veritasvpn.vpn

/**
 * Always-on lockdown ("Block connections without VPN") disconnect UX.
 *
 * When lockdown is on and VeritasVPN disconnects, Android keeps blocking all
 * traffic. These decisions tell the UI when to warn before disconnecting and
 * when to explain the paused internet afterwards. Nothing here changes the
 * kill switch or the tunnel: lockdown stays fail-closed.
 *
 * Lockdown tracking combines three signals:
 * - the live VPN service ([VeritasVpnService.readServiceLockdown]), which stays
 *   alive after a lockdown disconnect because the interface is kept;
 * - the system settings sight ([VpnKillSwitch.readSight], never calls prepare);
 * - the last lockdown state this app observed while a VPN interface was up,
 *   used only when neither live source can prove on or off (for example a
 *   hidden Always-on package on HyperOS after the process was restarted).
 */
object LockdownDisconnect {
    enum class State { ON, OFF, UNKNOWN }

    fun resolve(
        settings: VpnKillSwitch.Sight?,
        serviceAlwaysOn: Boolean?,
        serviceLockdown: Boolean?,
        lastKnown: Boolean?,
    ): State {
        // A live service reporting both switches on is believed.
        if (serviceAlwaysOn == true && serviceLockdown == true) {
            // ...unless settings already prove lockdown is off.
            return if (settings == VpnKillSwitch.Sight.Off) State.OFF else State.ON
        }
        if (settings == VpnKillSwitch.Sight.On) return State.ON
        if (settings == VpnKillSwitch.Sight.Off) return State.OFF
        // Settings unreadable. The last proven state wins over a live service
        // "off", which can stay stale until the platform rebinds the service.
        if (lastKnown != null) return if (lastKnown) State.ON else State.OFF
        if (serviceLockdown == false) return State.OFF
        return State.UNKNOWN
    }

    /**
     * Value to remember for later unreadable reads. Unknown keeps the previous
     * remembered value.
     */
    fun remember(state: State, previous: Boolean?): Boolean? = when (state) {
        State.ON -> true
        State.OFF -> false
        State.UNKNOWN -> previous
    }

    /** Ask before disconnecting from the Dashboard while lockdown is on. */
    fun confirmBeforeDisconnect(connected: Boolean, state: State): Boolean =
        connected && state == State.ON

    /**
     * Persistent Dashboard notice while disconnected under lockdown, whichever
     * surface (app, widget, Quick Settings tile) ended the session.
     */
    fun showPausedNotice(
        connected: Boolean,
        connecting: Boolean,
        reconnecting: Boolean,
        signedIn: Boolean,
        state: State,
    ): Boolean = signedIn && !connected && !connecting && !reconnecting && state == State.ON

    /** Widget subtitle while disconnected under lockdown. */
    fun widgetPausedSubtitle(status: WidgetState.Status, state: State): Boolean =
        status == WidgetState.Status.DISCONNECTED && state == State.ON
}
