package cloud.veritasvpn.vpn

import android.content.Context
import cloud.veritasvpn.secure.SecurePrefs
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Persistent Shield master-switch / pause state, in the same encrypted
 * preferences as the four Shield category flags (veritas_vpn_settings).
 *
 * Listeners let the Shield screen follow changes made by VeritasVpnService
 * (for example the pause ending while the screen is open).
 */
object ShieldControlStore {
    private const val PREFS = "veritas_vpn_settings"
    private const val KEY_LIVE_MALICIOUS = "shield_block_malicious"
    private const val KEY_LIVE_ADS = "shield_block_ads"
    private const val KEY_LIVE_ADULT = "shield_block_adult"
    private const val KEY_LIVE_TRACKERS = "shield_block_trackers"
    private const val KEY_SAVED_PRESENT = "shield_saved_present"
    private const val KEY_SAVED_MALICIOUS = "shield_saved_malicious"
    private const val KEY_SAVED_ADS = "shield_saved_ads"
    private const val KEY_SAVED_ADULT = "shield_saved_adult"
    private const val KEY_SAVED_TRACKERS = "shield_saved_trackers"
    private const val KEY_MASTER_OFF = "shield_master_off"
    private const val KEY_PAUSED_UNTIL = "shield_paused_until_ms"
    private const val KEY_SYNC_PENDING = "shield_sync_pending"

    private val lock = Any()
    private val listeners = CopyOnWriteArraySet<() -> Unit>()

    private fun prefs(context: Context) = SecurePrefs.open(context, PREFS)

    fun addListener(listener: () -> Unit) {
        listeners.add(listener)
    }

    fun removeListener(listener: () -> Unit) {
        listeners.remove(listener)
    }

    private fun notifyChanged() {
        listeners.forEach { runCatching { it() } }
    }

    /** Raw stored state. Does not apply expiry. */
    fun read(context: Context): ShieldControlState = synchronized(lock) { readLocked(context) }

    private fun readLocked(context: Context): ShieldControlState {
        val p = prefs(context)
        val live = ShieldPolicy(
            blockMalicious = p.getBoolean(KEY_LIVE_MALICIOUS, true),
            blockAds = p.getBoolean(KEY_LIVE_ADS, false),
            blockAdult = p.getBoolean(KEY_LIVE_ADULT, false),
            blockTrackers = p.getBoolean(KEY_LIVE_TRACKERS, true),
        )
        val saved = if (p.getBoolean(KEY_SAVED_PRESENT, false)) {
            ShieldPolicy(
                blockMalicious = p.getBoolean(KEY_SAVED_MALICIOUS, true),
                blockAds = p.getBoolean(KEY_SAVED_ADS, false),
                blockAdult = p.getBoolean(KEY_SAVED_ADULT, false),
                blockTrackers = p.getBoolean(KEY_SAVED_TRACKERS, true),
            )
        } else {
            null
        }
        return ShieldControlState(
            live = live,
            saved = saved,
            masterOff = p.getBoolean(KEY_MASTER_OFF, false),
            pausedUntilEpochMs = p.getLong(KEY_PAUSED_UNTIL, 0L),
            syncPending = p.getBoolean(KEY_SYNC_PENDING, false),
        )
    }

    private fun writeLocked(context: Context, state: ShieldControlState) {
        val e = prefs(context).edit()
            .putBoolean(KEY_LIVE_MALICIOUS, state.live.blockMalicious)
            .putBoolean(KEY_LIVE_ADS, state.live.blockAds)
            .putBoolean(KEY_LIVE_ADULT, state.live.blockAdult)
            .putBoolean(KEY_LIVE_TRACKERS, state.live.blockTrackers)
            .putBoolean(KEY_SAVED_PRESENT, state.saved != null)
            .putBoolean(KEY_MASTER_OFF, state.masterOff)
            .putLong(KEY_PAUSED_UNTIL, state.pausedUntilEpochMs)
            .putBoolean(KEY_SYNC_PENDING, state.syncPending)
        state.saved?.let { saved ->
            e.putBoolean(KEY_SAVED_MALICIOUS, saved.blockMalicious)
                .putBoolean(KEY_SAVED_ADS, saved.blockAds)
                .putBoolean(KEY_SAVED_ADULT, saved.blockAdult)
                .putBoolean(KEY_SAVED_TRACKERS, saved.blockTrackers)
        }
        // commit: the pause must be on disk before the process can be killed.
        e.commit()
    }

    /** Current state after restoring an ended pause. */
    fun current(context: Context, nowMs: Long): ShieldControlState {
        reconcile(context, nowMs)
        return read(context)
    }

    /** Restore the saved mix if the pause ended. Returns true when it restored. */
    fun reconcile(context: Context, nowMs: Long): Boolean {
        val changed = synchronized(lock) {
            val before = readLocked(context)
            val t = ShieldControl.reconcileExpiry(before, nowMs)
            if (t.changed) writeLocked(context, t.state)
            t.changed
        }
        if (changed) notifyChanged()
        return changed
    }

    /** Apply a transition to the stored state. Returns the transition that was applied. */
    fun apply(
        context: Context,
        nowMs: Long,
        action: (ShieldControlState, Long) -> ShieldTransition,
    ): ShieldTransition {
        val result = synchronized(lock) {
            val before = readLocked(context)
            val t = action(before, nowMs)
            if (t.state != before) writeLocked(context, t.state)
            t
        }
        if (result.changed) notifyChanged()
        return result
    }

    fun setSyncPending(context: Context, pending: Boolean) {
        synchronized(lock) {
            val before = readLocked(context)
            if (before.syncPending != pending) writeLocked(context, before.copy(syncPending = pending))
        }
    }

    /** Mark that the live policy changed locally and is not on the server yet. */
    fun markSyncPending(context: Context) = setSyncPending(context, true)
}
