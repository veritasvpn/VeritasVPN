package cloud.veritasvpn.vpn

/**
 * Kill-switch status row in Settings.
 *
 * The live service read ([VeritasVpnService.readServiceLockdown]) is null when
 * the service is not running. Null is never shown as "off": with no service
 * read, settings can prove the switches are on, otherwise the row says to
 * check Android VPN settings.
 */
object KillSwitchStatus {
    enum class Switch { ON, OFF, UNKNOWN }

    enum class Overall {
        /** Always-on VPN and Block connections without VPN are both on. */
        ON,
        /** Always-on VPN is on, but Block connections without VPN is off. */
        ALWAYS_ON_ONLY,
        /** The live service reports Always-on VPN off. */
        OFF,
        /** Not readable right now, for example while disconnected. */
        CHECK_SETTINGS,
    }

    data class Status(
        val alwaysOn: Switch,
        val lockdown: Switch,
        val overall: Overall,
    )

    fun from(
        service: Pair<Boolean, Boolean>?,
        settings: VpnKillSwitch.Sight?,
    ): Status {
        if (service != null) {
            val alwaysOn = if (service.first) Switch.ON else Switch.OFF
            val lockdown = if (service.second) Switch.ON else Switch.OFF
            val overall = when {
                service.first && service.second ->
                    if (settings == VpnKillSwitch.Sight.Off) Overall.CHECK_SETTINGS else Overall.ON
                service.first -> Overall.ALWAYS_ON_ONLY
                settings == VpnKillSwitch.Sight.On -> Overall.CHECK_SETTINGS
                else -> Overall.OFF
            }
            return Status(alwaysOn, lockdown, overall)
        }
        return when (settings) {
            VpnKillSwitch.Sight.On -> Status(Switch.ON, Switch.ON, Overall.ON)
            // Without a live service read, an "off" settings read is not trusted
            // to claim the kill switch is off.
            VpnKillSwitch.Sight.Off,
            VpnKillSwitch.Sight.Unreadable,
            null,
            -> Status(Switch.UNKNOWN, Switch.UNKNOWN, Overall.CHECK_SETTINGS)
        }
    }
}
