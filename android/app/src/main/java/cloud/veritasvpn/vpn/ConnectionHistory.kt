package cloud.veritasvpn.vpn

import android.content.Context
import android.os.SystemClock
import com.google.gson.Gson
import com.google.gson.JsonSyntaxException
import java.io.File
import java.util.concurrent.Executors

/**
 * Pure on-device connection history model and logic.
 *
 * Records only when a VPN session started/ended, which mode (Direct or Stealth)
 * was in use, duration, and how it ended. Never stores IPs, network names, or
 * sites, and is never transmitted to any server.
 */
object ConnectionHistory {

    const val MAX_ENTRIES = 200
    const val MAX_AGE_MS = 90L * 24L * 60L * 60L * 1000L

    enum class Mode(val wire: String) {
        DIRECT("direct"),
        STEALTH("stealth");

        companion object {
            fun fromTransport(transport: String?): Mode =
                if (transport.equals("stealth", ignoreCase = true)) STEALTH else DIRECT

            fun fromWire(wire: String?): Mode =
                if (wire.equals("stealth", ignoreCase = true)) STEALTH else DIRECT
        }
    }

    enum class EndReason(val wire: String) {
        USER_DISCONNECTED("user_disconnected"),
        CONNECTION_LOST("connection_lost");

        companion object {
            fun fromWire(wire: String?): EndReason =
                if (wire.equals("user_disconnected", ignoreCase = true)) USER_DISCONNECTED
                else CONNECTION_LOST
        }
    }

    data class Entry(
        val startMs: Long,
        val endMs: Long,
        val durationMs: Long,
        val mode: Mode,
        val endReason: EndReason,
    )

    data class ActiveSession(
        val startWallMs: Long,
        val startElapsedMs: Long,
        val mode: Mode,
    )

    data class State(
        val entries: List<Entry> = emptyList(),
        val active: ActiveSession? = null,
    )

    private data class WireEntry(
        val start_ms: Long = 0L,
        val end_ms: Long = 0L,
        val duration_ms: Long? = null,
        val mode: String? = null,
        val end_reason: String? = null,
    )

    private data class WireActive(
        val start_wall_ms: Long = 0L,
        val start_elapsed_ms: Long = -1L,
        val mode: String? = null,
    )

    private data class WireFile(
        val entries: List<WireEntry>? = null,
        val active: WireActive? = null,
    )

    private val gson = Gson()

    /**
     * Computes a non-negative duration. Prefers monotonic elapsed realtime so
     * device wall-clock jumps never produce negative or distorted durations.
     */
    fun computeDurationMs(
        startElapsedMs: Long,
        endElapsedMs: Long,
        startWallMs: Long,
        endWallMs: Long,
    ): Long {
        if (startElapsedMs >= 0L && endElapsedMs >= startElapsedMs) {
            return endElapsedMs - startElapsedMs
        }
        return (endWallMs - startWallMs).coerceAtLeast(0L)
    }

    /**
     * Drops entries older than [maxAgeMs] relative to [nowMs], sorts newest
     * first, and keeps at most [maxEntries].
     */
    fun trim(
        entries: List<Entry>,
        nowMs: Long,
        maxEntries: Int = MAX_ENTRIES,
        maxAgeMs: Long = MAX_AGE_MS,
    ): List<Entry> {
        val cutoff = nowMs - maxAgeMs
        return entries
            .filter { it.endMs >= cutoff || it.startMs >= cutoff }
            .sortedByDescending { it.startMs }
            .take(maxEntries.coerceAtLeast(0))
    }

    /**
     * Starts an active session if recording is enabled and no session is
     * already open (roaming reconnects stay merged in the same session).
     */
    fun startSession(
        state: State,
        enabled: Boolean,
        nowWallMs: Long,
        nowElapsedMs: Long,
        transport: String?,
    ): State {
        if (!enabled) return state
        if (state.active != null) return state
        return state.copy(
            active = ActiveSession(
                startWallMs = nowWallMs,
                startElapsedMs = nowElapsedMs,
                mode = Mode.fromTransport(transport),
            ),
        )
    }

    /** Updates the recorded mode on the active session without splitting it. */
    fun updateActiveMode(state: State, transport: String?): State {
        val active = state.active ?: return state
        val mode = Mode.fromTransport(transport)
        if (active.mode == mode) return state
        return state.copy(active = active.copy(mode = mode))
    }

    /** Closes the active session (if any), appends it, and trims the list. */
    fun finishSession(
        state: State,
        nowWallMs: Long,
        nowElapsedMs: Long,
        reason: EndReason,
        maxEntries: Int = MAX_ENTRIES,
        maxAgeMs: Long = MAX_AGE_MS,
    ): State {
        val active = state.active ?: return state
        val durationMs = computeDurationMs(
            startElapsedMs = active.startElapsedMs,
            endElapsedMs = nowElapsedMs,
            startWallMs = active.startWallMs,
            endWallMs = nowWallMs,
        )
        val endWallMs = if (nowWallMs >= active.startWallMs) nowWallMs else active.startWallMs + durationMs
        val entry = Entry(
            startMs = active.startWallMs,
            endMs = endWallMs,
            durationMs = durationMs,
            mode = active.mode,
            endReason = reason,
        )
        val trimmed = trim(listOf(entry) + state.entries, nowWallMs, maxEntries, maxAgeMs)
        return State(entries = trimmed, active = null)
    }

    /**
     * Closes a dangling active session left behind by a crash or process kill.
     * Because elapsedRealtime may have reset after a reboot, uses wall clock
     * if elapsedRealtime is smaller than the recorded start.
     */
    fun recoverOpenSession(
        state: State,
        nowWallMs: Long,
        nowElapsedMs: Long,
        maxEntries: Int = MAX_ENTRIES,
        maxAgeMs: Long = MAX_AGE_MS,
    ): State {
        if (state.active == null) return state
        return finishSession(
            state = state,
            nowWallMs = nowWallMs,
            nowElapsedMs = nowElapsedMs,
            reason = EndReason.CONNECTION_LOST,
            maxEntries = maxEntries,
            maxAgeMs = maxAgeMs,
        )
    }

    fun formatDuration(durationMs: Long): String {
        val totalMinutes = (durationMs.coerceAtLeast(0L)) / 60_000L
        if (totalMinutes < 1L) return "< 1m"
        val days = totalMinutes / (24L * 60L)
        val hours = (totalMinutes % (24L * 60L)) / 60L
        val minutes = totalMinutes % 60L
        return when {
            days > 0L && hours > 0L -> "${days}d ${hours}h"
            days > 0L -> "${days}d"
            hours > 0L && minutes > 0L -> "${hours}h ${minutes}m"
            hours > 0L -> "${hours}h"
            else -> "${minutes}m"
        }
    }

    fun serialize(state: State): String {
        val wire = WireFile(
            entries = state.entries.map {
                WireEntry(
                    start_ms = it.startMs,
                    end_ms = it.endMs,
                    duration_ms = it.durationMs,
                    mode = it.mode.wire,
                    end_reason = it.endReason.wire,
                )
            },
            active = state.active?.let {
                WireActive(
                    start_wall_ms = it.startWallMs,
                    start_elapsed_ms = it.startElapsedMs,
                    mode = it.mode.wire,
                )
            },
        )
        return gson.toJson(wire)
    }

    fun deserialize(raw: String?): State {
        if (raw.isNullOrBlank()) return State()
        return try {
            val wire = gson.fromJson(raw, WireFile::class.java) ?: return State()
            val entries = wire.entries.orEmpty().mapNotNull { item ->
                if (item.start_ms <= 0L) return@mapNotNull null
                val endMs = if (item.end_ms >= item.start_ms) item.end_ms else item.start_ms
                val dur = (item.duration_ms ?: (endMs - item.start_ms)).coerceAtLeast(0L)
                Entry(
                    startMs = item.start_ms,
                    endMs = endMs,
                    durationMs = dur,
                    mode = Mode.fromWire(item.mode),
                    endReason = EndReason.fromWire(item.end_reason),
                )
            }
            val active = wire.active?.takeIf { it.start_wall_ms > 0L }?.let {
                ActiveSession(
                    startWallMs = it.start_wall_ms,
                    startElapsedMs = it.start_elapsed_ms,
                    mode = Mode.fromWire(it.mode),
                )
            }
            State(entries = entries, active = active)
        } catch (_: JsonSyntaxException) {
            State()
        } catch (_: Exception) {
            State()
        }
    }
}

/**
 * Local file persistence and async write queue for [ConnectionHistory].
 * Stored only in app-private filesDir (allowBackup is false).
 */
object ConnectionHistoryStore {
    private const val PREFS_NAME = "veritas_connection_history"
    private const val KEY_ENABLED = "enabled"
    private const val FILE_NAME = "connection_history.json"

    private val lock = Any()
    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "veritas-conn-history").apply { isDaemon = true }
    }

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun file(context: Context): File =
        File(context.applicationContext.filesDir, FILE_NAME)

    fun isEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_ENABLED, false)

    fun setEnabled(context: Context, enabled: Boolean, deleteExisting: Boolean = false) {
        val app = context.applicationContext
        prefs(app).edit().putBoolean(KEY_ENABLED, enabled).apply()
        if (deleteExisting) {
            deleteAll(app)
        } else if (!enabled) {
            ioExecutor.execute {
                synchronized(lock) {
                    val state = readLocked(app)
                    if (state.active != null) {
                        writeLocked(app, state.copy(active = null))
                    }
                }
            }
        }
    }

    fun readEntries(context: Context): List<ConnectionHistory.Entry> {
        val app = context.applicationContext
        val now = System.currentTimeMillis()
        synchronized(lock) {
            val state = readLocked(app)
            return ConnectionHistory.trim(state.entries, now)
        }
    }

    fun deleteAll(context: Context) {
        val app = context.applicationContext
        synchronized(lock) {
            runCatching { file(app).delete() }
        }
    }

    fun recoverCrashedSession(context: Context) {
        val app = context.applicationContext
        val nowWall = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()
        ioExecutor.execute {
            synchronized(lock) {
                val state = readLocked(app)
                if (state.active != null) {
                    val next = ConnectionHistory.recoverOpenSession(state, nowWall, nowElapsed)
                    writeLocked(app, next)
                }
            }
        }
    }

    fun onConnected(context: Context, transport: String?) {
        val app = context.applicationContext
        if (!isEnabled(app)) return
        val nowWall = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()
        ioExecutor.execute {
            synchronized(lock) {
                if (!isEnabled(app)) return@execute
                val state = readLocked(app)
                val next = ConnectionHistory.startSession(
                    state = state,
                    enabled = true,
                    nowWallMs = nowWall,
                    nowElapsedMs = nowElapsed,
                    transport = transport,
                )
                if (next != state) writeLocked(app, next)
            }
        }
    }

    fun onModeUpdated(context: Context, transport: String?) {
        val app = context.applicationContext
        ioExecutor.execute {
            synchronized(lock) {
                val state = readLocked(app)
                val next = ConnectionHistory.updateActiveMode(state, transport)
                if (next != state) writeLocked(app, next)
            }
        }
    }

    fun onDisconnected(context: Context, reason: ConnectionHistory.EndReason) {
        val app = context.applicationContext
        val nowWall = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()
        ioExecutor.execute {
            synchronized(lock) {
                val state = readLocked(app)
                if (state.active == null) return@execute
                val next = ConnectionHistory.finishSession(
                    state = state,
                    nowWallMs = nowWall,
                    nowElapsedMs = nowElapsed,
                    reason = reason,
                )
                writeLocked(app, next)
            }
        }
    }

    private fun readLocked(app: Context): ConnectionHistory.State {
        val f = file(app)
        if (!f.exists()) return ConnectionHistory.State()
        val raw = runCatching { f.readText(Charsets.UTF_8) }.getOrNull()
        return ConnectionHistory.deserialize(raw)
    }

    private fun writeLocked(app: Context, state: ConnectionHistory.State) {
        val f = file(app)
        val tmp = File(f.parentFile, "$FILE_NAME.tmp")
        runCatching {
            tmp.writeText(ConnectionHistory.serialize(state), Charsets.UTF_8)
            if (!tmp.renameTo(f)) {
                f.writeText(ConnectionHistory.serialize(state), Charsets.UTF_8)
                tmp.delete()
            }
        }
    }
}
