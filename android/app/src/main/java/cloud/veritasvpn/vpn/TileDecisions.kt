package cloud.veritasvpn.vpn

/** Quick Settings tile state and tap decisions, free of Android types for tests. */
object TileDecisions {
    enum class Tap {
        /** Tunnel is up: disconnect, same as the circle tap. */
        DISCONNECT,
        /** Tunnel is down and every gate passes: ask the service to connect. */
        CONNECT,
        /** Needs the app: signed out, VPN consent, or the kill switch is off. */
        OPEN_APP,
        /** A connect or disconnect is already running. */
        IGNORE,
    }

    enum class Look { ACTIVE, INACTIVE, UNAVAILABLE }

    fun tap(
        sessionActive: Boolean,
        transitionRunning: Boolean,
        signedIn: Boolean,
        vpnConsentGranted: Boolean,
        killSwitchOn: Boolean,
    ): Tap {
        if (transitionRunning) return Tap.IGNORE
        if (sessionActive) return Tap.DISCONNECT
        if (!signedIn || !vpnConsentGranted || !killSwitchOn) return Tap.OPEN_APP
        return Tap.CONNECT
    }

    fun look(sessionActive: Boolean, signedIn: Boolean): Look = when {
        sessionActive -> Look.ACTIVE
        !signedIn -> Look.UNAVAILABLE
        else -> Look.INACTIVE
    }
}
