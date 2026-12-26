package cloud.veritasvpn.vpn

/**
 * Home-screen widget state and tap decisions, free of Android types for tests
 * (zero-cost features plan, items 2 and 3).
 *
 * The widget uses the same tap rules as the Quick Settings tile
 * ([TileDecisions]): disconnect while connected, connect only when sign-in,
 * VPN consent and the kill switch are all in place, otherwise open the app.
 */
object WidgetState {
    enum class Status { CONNECTED, DISCONNECTED, SIGNED_OUT }

    /** Which label the action button shows. */
    enum class Action { CONNECT, DISCONNECT, OPEN_APP }

    data class Model(
        val status: Status,
        val action: Action,
        /** Show "Asunción, Paraguay" under the status. */
        val showLocation: Boolean,
        /** Weekly ads + trackers, or null when unknown or signed out. */
        val weeklyBlocked: Long?,
        /** Disconnected while Always-on lockdown blocks traffic: show the paused subtitle. */
        val showLockdownPaused: Boolean = false,
    )

    fun model(
        sessionActive: Boolean,
        signedIn: Boolean,
        vpnConsentGranted: Boolean,
        killSwitchOn: Boolean,
        weeklyAdsAndTrackers: Long?,
        lockdown: LockdownDisconnect.State = LockdownDisconnect.State.UNKNOWN,
    ): Model {
        val status = when {
            sessionActive -> Status.CONNECTED
            !signedIn -> Status.SIGNED_OUT
            else -> Status.DISCONNECTED
        }
        val tap = TileDecisions.tap(
            sessionActive = sessionActive,
            transitionRunning = false,
            signedIn = signedIn,
            vpnConsentGranted = vpnConsentGranted,
            killSwitchOn = killSwitchOn,
        )
        val action = when (tap) {
            TileDecisions.Tap.DISCONNECT -> Action.DISCONNECT
            TileDecisions.Tap.CONNECT -> Action.CONNECT
            TileDecisions.Tap.OPEN_APP, TileDecisions.Tap.IGNORE -> Action.OPEN_APP
        }
        val weekly = weeklyAdsAndTrackers?.takeIf { signedIn && it >= 0 }
        return Model(
            status = status,
            action = action,
            showLocation = status == Status.CONNECTED,
            weeklyBlocked = weekly,
            showLockdownPaused = LockdownDisconnect.widgetPausedSubtitle(status, lockdown),
        )
    }

    /** Weekly ads + trackers from the account counts. Null when counts are unknown. */
    fun weeklyAdsAndTrackers(blocks: ShieldBlocks?): Long? {
        val week = blocks?.week ?: return null
        return week.ads.coerceAtLeast(0) + week.trackers.coerceAtLeast(0)
    }
}
