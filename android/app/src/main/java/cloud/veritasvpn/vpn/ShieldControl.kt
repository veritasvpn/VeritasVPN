package cloud.veritasvpn.vpn

/**
 * Veritas Shield master switch and 10-minute pause.
 *
 * Pure state machine shared by the Shield screen, MainActivity and
 * VeritasVpnService. No Android types, so it is unit tested on the JVM.
 *
 * The four live category flags stay where they were (VpnSettings shield_block_*),
 * because that is what peer create and the service read. This object decides
 * what those flags, the saved mix and the pause deadline become after each action.
 */
enum class ShieldMode { ON, OFF, PAUSED }

/** Result of one user action or one expiry check. */
data class ShieldTransition(
    val state: ShieldControlState,
    /** Live policy the server should get, or null when nothing changed on the wire. */
    val syncPolicy: ShieldPolicy?,
    val changed: Boolean,
)

data class ShieldControlState(
    /** What the peer is filtering with right now (all false while off or paused). */
    val live: ShieldPolicy,
    /** The mix to bring back when Shield is turned on or the pause ends. Null = never saved. */
    val saved: ShieldPolicy?,
    /** True after the user turned Shield off with the master switch (or turned every category off). */
    val masterOff: Boolean,
    /** Epoch ms when an active pause ends. 0 = not paused. */
    val pausedUntilEpochMs: Long,
    /** The live policy still has to reach the current peer (offline or the PATCH failed). */
    val syncPending: Boolean,
) {
    fun isPaused(nowMs: Long): Boolean = pausedUntilEpochMs > 0L && nowMs < pausedUntilEpochMs

    fun mode(nowMs: Long): ShieldMode = when {
        isPaused(nowMs) -> ShieldMode.PAUSED
        masterOff || !live.anyOn() -> ShieldMode.OFF
        else -> ShieldMode.ON
    }

    fun remainingMs(nowMs: Long): Long = if (isPaused(nowMs)) pausedUntilEpochMs - nowMs else 0L
}

fun ShieldPolicy.anyOn(): Boolean = blockMalicious || blockAds || blockTrackers || blockAdult

object ShieldControl {
    const val PAUSE_MS: Long = 10 * 60 * 1000L

    val ALL_OFF = ShieldPolicy(blockMalicious = false, blockAds = false, blockAdult = false, blockTrackers = false)

    /** Sensible defaults when nothing was saved: malicious and trackers on, ads and adult off. */
    val DEFAULTS = ShieldPolicy()

    private fun ShieldControlState.unchanged() = ShieldTransition(this, null, false)

    private fun restoreMix(saved: ShieldPolicy?): ShieldPolicy =
        if (saved != null && saved.anyOn()) saved else DEFAULTS

    /** Startup / timer / foreground check: restore the saved mix once the pause has ended. */
    fun reconcileExpiry(state: ShieldControlState, nowMs: Long): ShieldTransition {
        if (state.pausedUntilEpochMs <= 0L || nowMs < state.pausedUntilEpochMs) return state.unchanged()
        val restored = restoreMix(state.saved)
        val next = state.copy(live = restored, masterOff = false, pausedUntilEpochMs = 0L, syncPending = true)
        return ShieldTransition(next, restored, true)
    }

    fun setMaster(state: ShieldControlState, on: Boolean, nowMs: Long): ShieldTransition {
        val expired = reconcileExpiry(state, nowMs)
        val s = expired.state
        if (on) {
            if (s.isPaused(nowMs)) return resume(s, nowMs).let { it.copy(changed = true) }
            if (s.mode(nowMs) == ShieldMode.ON) return expired
            val restored = restoreMix(s.saved)
            return ShieldTransition(s.copy(live = restored, masterOff = false, pausedUntilEpochMs = 0L), restored, true)
        }
        if (s.isPaused(nowMs)) {
            // Master off while paused: stay off, keep the paused mix for later.
            return ShieldTransition(s.copy(live = ALL_OFF, masterOff = true, pausedUntilEpochMs = 0L), ALL_OFF, true)
        }
        if (s.mode(nowMs) == ShieldMode.OFF) {
            return if (s.masterOff) expired else expired.copy(
                state = s.copy(masterOff = true),
                changed = true,
            )
        }
        return ShieldTransition(s.copy(live = ALL_OFF, saved = s.live, masterOff = true, pausedUntilEpochMs = 0L), ALL_OFF, true)
    }

    fun pause(state: ShieldControlState, nowMs: Long): ShieldTransition {
        val expired = reconcileExpiry(state, nowMs)
        val s = expired.state
        if (s.mode(nowMs) != ShieldMode.ON) return expired
        val next = s.copy(
            saved = s.live,
            live = ALL_OFF,
            masterOff = false,
            pausedUntilEpochMs = nowMs + PAUSE_MS,
        )
        return ShieldTransition(next, ALL_OFF, true)
    }

    fun resume(state: ShieldControlState, nowMs: Long): ShieldTransition {
        val expired = reconcileExpiry(state, nowMs)
        val s = expired.state
        if (!s.isPaused(nowMs)) return expired
        val restored = restoreMix(s.saved)
        return ShieldTransition(s.copy(live = restored, masterOff = false, pausedUntilEpochMs = 0L), restored, true)
    }

    /** One of the four category switches changed to [next]. */
    fun setCategories(state: ShieldControlState, next: ShieldPolicy, nowMs: Long): ShieldTransition {
        val expired = reconcileExpiry(state, nowMs)
        val s = expired.state
        val inactive = s.mode(nowMs) != ShieldMode.ON
        if (inactive) {
            // While off or paused the switches show off. Turning one on re-enables
            // Shield with exactly the categories now switched on, and ends any pause.
            if (!next.anyOn()) return expired
            return ShieldTransition(
                s.copy(live = next, saved = next, masterOff = false, pausedUntilEpochMs = 0L),
                next,
                true,
            )
        }
        if (!next.anyOn()) {
            // Turning off the last category is the same as turning Shield off.
            return ShieldTransition(s.copy(live = ALL_OFF, saved = s.live, masterOff = true), ALL_OFF, true)
        }
        if (next == s.live) return expired
        return ShieldTransition(s.copy(live = next, saved = next), next, true)
    }

    /** "9:42" for a remaining time in ms, rounded up so 10:00 shows at the start. */
    fun formatRemaining(remainingMs: Long): String {
        val totalSec = ((remainingMs.coerceAtLeast(0L) + 999L) / 1000L)
        val m = totalSec / 60
        val sec = totalSec % 60
        return "$m:" + sec.toString().padStart(2, '0')
    }
}
