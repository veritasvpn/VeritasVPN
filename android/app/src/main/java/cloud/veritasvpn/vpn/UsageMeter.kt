package cloud.veritasvpn.vpn

import android.content.Context
import android.os.SystemClock
import com.google.gson.Gson
import com.google.gson.JsonSyntaxException
import java.io.File
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

/**
 * Pure on-device VPN data usage accumulator.
 *
 * Counts rx/tx bytes through the WireGuard tunnel per local day and per local
 * month, stored only on this device. Never transmitted to any server.
 */
object UsageMeter {

    const val MAX_MONTHS = 12
    const val MAX_DAYS = 31

    private val monthFmt: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM")
    private val dayFmt: DateTimeFormatter = DateTimeFormatter.ISO_LOCAL_DATE
    private val gson = Gson()

    data class Bucket(
        val rxBytes: Long = 0L,
        val txBytes: Long = 0L,
    ) {
        val totalBytes: Long get() = rxBytes + txBytes
    }

    data class State(
        val months: Map<String, Bucket> = emptyMap(),
        val days: Map<String, Bucket> = emptyMap(),
        val lastSampleRx: Long = 0L,
        val lastSampleTx: Long = 0L,
        val hasBaseline: Boolean = false,
    )

    data class Summary(
        val today: Bucket = Bucket(),
        val month: Bucket = Bucket(),
    )

    private data class WireBucket(
        val rx: Long = 0L,
        val tx: Long = 0L,
    )

    private data class WireFile(
        val months: Map<String, WireBucket>? = null,
        val days: Map<String, WireBucket>? = null,
    )

    fun monthKey(date: LocalDate): String = date.format(monthFmt)

    fun dayKey(date: LocalDate): String = date.format(dayFmt)

    /**
     * Incorporates a new WireGuard cumulative counter sample.
     *
     * Counters restart at zero on every new tunnel or rebuild, so whenever a
     * sample is smaller than the previous sample we treat the new value itself
     * as the delta.
     */
    fun recordSample(
        state: State,
        rxBytes: Long,
        txBytes: Long,
        today: LocalDate,
    ): State {
        val rx = rxBytes.coerceAtLeast(0L)
        val tx = txBytes.coerceAtLeast(0L)
        val deltaRx = if (!state.hasBaseline || rx < state.lastSampleRx) rx else rx - state.lastSampleRx
        val deltaTx = if (!state.hasBaseline || tx < state.lastSampleTx) tx else tx - state.lastSampleTx

        if (deltaRx == 0L && deltaTx == 0L) {
            return state.copy(lastSampleRx = rx, lastSampleTx = tx, hasBaseline = true)
        }

        val mKey = monthKey(today)
        val dKey = dayKey(today)

        val nextMonths = state.months.toMutableMap()
        val prevMonth = nextMonths[mKey] ?: Bucket()
        nextMonths[mKey] = Bucket(prevMonth.rxBytes + deltaRx, prevMonth.txBytes + deltaTx)

        val nextDays = state.days.toMutableMap()
        val prevDay = nextDays[dKey] ?: Bucket()
        nextDays[dKey] = Bucket(prevDay.rxBytes + deltaRx, prevDay.txBytes + deltaTx)

        return State(
            months = pruneNewest(nextMonths, MAX_MONTHS),
            days = pruneNewest(nextDays, MAX_DAYS),
            lastSampleRx = rx,
            lastSampleTx = tx,
            hasBaseline = true,
        )
    }

    /** Resets the in-session counter baseline when the tunnel stops. */
    fun onSessionEnded(state: State): State =
        state.copy(lastSampleRx = 0L, lastSampleTx = 0L, hasBaseline = false)

    fun summary(state: State, today: LocalDate): Summary = Summary(
        today = state.days[dayKey(today)] ?: Bucket(),
        month = state.months[monthKey(today)] ?: Bucket(),
    )

    private fun pruneNewest(map: Map<String, Bucket>, limit: Int): Map<String, Bucket> {
        if (map.size <= limit) return map.toSortedMap()
        return map.entries
            .sortedByDescending { it.key }
            .take(limit)
            .associate { it.key to it.value }
            .toSortedMap()
    }

    fun serialize(state: State): String {
        val wire = WireFile(
            months = state.months.mapValues { WireBucket(it.value.rxBytes, it.value.txBytes) },
            days = state.days.mapValues { WireBucket(it.value.rxBytes, it.value.txBytes) },
        )
        return gson.toJson(wire)
    }

    fun deserialize(raw: String?): State {
        if (raw.isNullOrBlank()) return State()
        return try {
            val wire = gson.fromJson(raw, WireFile::class.java) ?: return State()
            val months = wire.months.orEmpty()
                .filterKeys { it.matches(Regex("\\d{4}-\\d{2}")) }
                .mapValues { Bucket(it.value.rx.coerceAtLeast(0L), it.value.tx.coerceAtLeast(0L)) }
            val days = wire.days.orEmpty()
                .filterKeys { it.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) }
                .mapValues { Bucket(it.value.rx.coerceAtLeast(0L), it.value.tx.coerceAtLeast(0L)) }
            State(
                months = pruneNewest(months, MAX_MONTHS),
                days = pruneNewest(days, MAX_DAYS),
            )
        } catch (_: JsonSyntaxException) {
            State()
        } catch (_: Exception) {
            State()
        }
    }
}

/**
 * Local file persistence for [UsageMeter] with throttled background flushes
 * (at most every 30s while connected, and immediately on disconnect or reset).
 */
object UsageMeterStore {
    private const val FILE_NAME = "usage_meter.json"
    private const val FLUSH_INTERVAL_MS = 30_000L

    private val lock = Any()
    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "veritas-usage-meter").apply { isDaemon = true }
    }

    @Volatile private var loaded = false
    private var cachedState = UsageMeter.State()
    private var dirty = false
    private var lastFlushElapsedMs = 0L

    private fun file(context: Context): File =
        File(context.applicationContext.filesDir, FILE_NAME)

    private fun ensureLoadedLocked(app: Context) {
        if (loaded) return
        val f = file(app)
        val raw = if (f.exists()) runCatching { f.readText(Charsets.UTF_8) }.getOrNull() else null
        cachedState = UsageMeter.deserialize(raw)
        loaded = true
    }

    fun recordSample(context: Context, rxBytes: Long, txBytes: Long) {
        val app = context.applicationContext
        val today = LocalDate.now()
        val nowElapsed = SystemClock.elapsedRealtime()
        var snapshotToPersist: UsageMeter.State? = null
        synchronized(lock) {
            ensureLoadedLocked(app)
            val prev = cachedState
            val next = UsageMeter.recordSample(prev, rxBytes, txBytes, today)
            cachedState = next
            if (next.months != prev.months || next.days != prev.days) {
                dirty = true
            }
            if (dirty && (lastFlushElapsedMs == 0L || nowElapsed - lastFlushElapsedMs >= FLUSH_INTERVAL_MS)) {
                snapshotToPersist = next
                dirty = false
                lastFlushElapsedMs = nowElapsed
            }
        }
        snapshotToPersist?.let { state ->
            ioExecutor.execute { writeFileAtomic(app, state) }
        }
    }

    fun onSessionEnded(context: Context) {
        val app = context.applicationContext
        var snapshotToPersist: UsageMeter.State? = null
        synchronized(lock) {
            ensureLoadedLocked(app)
            cachedState = UsageMeter.onSessionEnded(cachedState)
            if (dirty) {
                snapshotToPersist = cachedState
                dirty = false
                lastFlushElapsedMs = SystemClock.elapsedRealtime()
            }
        }
        snapshotToPersist?.let { state ->
            ioExecutor.execute { writeFileAtomic(app, state) }
        }
    }

    fun readSummary(context: Context): UsageMeter.Summary {
        val app = context.applicationContext
        val today = LocalDate.now()
        synchronized(lock) {
            ensureLoadedLocked(app)
            return UsageMeter.summary(cachedState, today)
        }
    }

    fun reset(context: Context) {
        val app = context.applicationContext
        synchronized(lock) {
            cachedState = UsageMeter.State()
            loaded = true
            dirty = false
            lastFlushElapsedMs = 0L
        }
        ioExecutor.execute {
            runCatching { file(app).delete() }
        }
    }

    private fun writeFileAtomic(app: Context, state: UsageMeter.State) {
        val f = file(app)
        val tmp = File(f.parentFile, "$FILE_NAME.tmp")
        runCatching {
            tmp.writeText(UsageMeter.serialize(state), Charsets.UTF_8)
            if (!tmp.renameTo(f)) {
                f.writeText(UsageMeter.serialize(state), Charsets.UTF_8)
                tmp.delete()
            }
        }
    }
}
