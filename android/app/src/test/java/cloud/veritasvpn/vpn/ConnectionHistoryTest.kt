package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionHistoryTest {

    @Test
    fun startSessionDoesNothingWhenDisabled() {
        val state = ConnectionHistory.startSession(
            state = ConnectionHistory.State(),
            enabled = false,
            nowWallMs = 1_000_000L,
            nowElapsedMs = 5_000L,
            transport = "udp",
        )
        assertNull(state.active)
        assertTrue(state.entries.isEmpty())
    }

    @Test
    fun roamingReconnectMergesIntoSameSession() {
        var state = ConnectionHistory.startSession(
            state = ConnectionHistory.State(),
            enabled = true,
            nowWallMs = 1_000_000L,
            nowElapsedMs = 10_000L,
            transport = "udp",
        )
        // Second connect event while session is still active (roaming reconnect)
        state = ConnectionHistory.startSession(
            state = state,
            enabled = true,
            nowWallMs = 1_030_000L,
            nowElapsedMs = 40_000L,
            transport = "udp",
        )
        state = ConnectionHistory.finishSession(
            state = state,
            nowWallMs = 1_120_000L,
            nowElapsedMs = 130_000L,
            reason = ConnectionHistory.EndReason.USER_DISCONNECTED,
        )
        assertNull(state.active)
        assertEquals(1, state.entries.size)
        assertEquals(120_000L, state.entries.first().durationMs)
        assertEquals(ConnectionHistory.Mode.DIRECT, state.entries.first().mode)
        assertEquals(ConnectionHistory.EndReason.USER_DISCONNECTED, state.entries.first().endReason)
    }

    @Test
    fun durationUsesElapsedRealtimeAcrossBackwardClockJump() {
        val start = ConnectionHistory.startSession(
            state = ConnectionHistory.State(),
            enabled = true,
            nowWallMs = 2_000_000L,
            nowElapsedMs = 10_000L,
            transport = "stealth",
        )
        // Wall clock jumped backwards by 1 hour, but elapsed realtime advanced 5 minutes
        val finished = ConnectionHistory.finishSession(
            state = start,
            nowWallMs = 2_000_000L - 3_600_000L,
            nowElapsedMs = 10_000L + 300_000L,
            reason = ConnectionHistory.EndReason.USER_DISCONNECTED,
        )
        assertEquals(1, finished.entries.size)
        assertEquals(300_000L, finished.entries.first().durationMs)
        assertEquals(ConnectionHistory.Mode.STEALTH, finished.entries.first().mode)
    }

    @Test
    fun durationClampsToZeroWhenBothClocksGoBackwards() {
        val duration = ConnectionHistory.computeDurationMs(
            startElapsedMs = 50_000L,
            endElapsedMs = 10_000L,
            startWallMs = 2_000_000L,
            endWallMs = 1_000_000L,
        )
        assertEquals(0L, duration)
    }

    @Test
    fun recoverOpenSessionMarksCrashAsConnectionLost() {
        val open = ConnectionHistory.startSession(
            state = ConnectionHistory.State(),
            enabled = true,
            nowWallMs = 10_000_000L,
            nowElapsedMs = 100_000L,
            transport = "udp",
        )
        val recovered = ConnectionHistory.recoverOpenSession(
            state = open,
            nowWallMs = 10_600_000L,
            nowElapsedMs = 700_000L,
        )
        assertNull(recovered.active)
        assertEquals(1, recovered.entries.size)
        assertEquals(ConnectionHistory.EndReason.CONNECTION_LOST, recovered.entries.first().endReason)
        assertEquals(600_000L, recovered.entries.first().durationMs)
    }

    @Test
    fun trimCapsAt200EntriesNewestFirst() {
        val now = 100_000_000L
        val entries = (1..250).map { i ->
            ConnectionHistory.Entry(
                startMs = now - i * 60_000L,
                endMs = now - i * 60_000L + 30_000L,
                durationMs = 30_000L,
                mode = ConnectionHistory.Mode.DIRECT,
                endReason = ConnectionHistory.EndReason.USER_DISCONNECTED,
            )
        }
        val trimmed = ConnectionHistory.trim(entries, nowMs = now)
        assertEquals(ConnectionHistory.MAX_ENTRIES, trimmed.size)
        assertEquals(now - 60_000L, trimmed.first().startMs)
        assertEquals(now - 200 * 60_000L, trimmed.last().startMs)
    }

    @Test
    fun trimDropsEntriesOlderThan90Days() {
        val now = 200L * 24L * 60L * 60L * 1000L
        val recent = ConnectionHistory.Entry(
            startMs = now - 10_000L,
            endMs = now - 5_000L,
            durationMs = 5_000L,
            mode = ConnectionHistory.Mode.DIRECT,
            endReason = ConnectionHistory.EndReason.USER_DISCONNECTED,
        )
        val old = ConnectionHistory.Entry(
            startMs = now - ConnectionHistory.MAX_AGE_MS - 120_000L,
            endMs = now - ConnectionHistory.MAX_AGE_MS - 60_000L,
            durationMs = 60_000L,
            mode = ConnectionHistory.Mode.STEALTH,
            endReason = ConnectionHistory.EndReason.CONNECTION_LOST,
        )
        val trimmed = ConnectionHistory.trim(listOf(old, recent), nowMs = now)
        assertEquals(1, trimmed.size)
        assertEquals(recent.startMs, trimmed.first().startMs)
    }

    @Test
    fun serializationRoundTripAndCorruptInput() {
        val state = ConnectionHistory.State(
            entries = listOf(
                ConnectionHistory.Entry(
                    startMs = 1_700_000_000_000L,
                    endMs = 1_700_000_600_000L,
                    durationMs = 600_000L,
                    mode = ConnectionHistory.Mode.STEALTH,
                    endReason = ConnectionHistory.EndReason.USER_DISCONNECTED,
                ),
            ),
            active = ConnectionHistory.ActiveSession(
                startWallMs = 1_700_001_000_000L,
                startElapsedMs = 42_000L,
                mode = ConnectionHistory.Mode.DIRECT,
            ),
        )
        val json = ConnectionHistory.serialize(state)
        val parsed = ConnectionHistory.deserialize(json)
        assertEquals(state, parsed)
        assertEquals(ConnectionHistory.State(), ConnectionHistory.deserialize("{not valid json"))
        assertEquals(ConnectionHistory.State(), ConnectionHistory.deserialize(""))
    }

    @Test
    fun formatDurationHumanReadable() {
        assertEquals("< 1m", ConnectionHistory.formatDuration(0L))
        assertEquals("< 1m", ConnectionHistory.formatDuration(59_000L))
        assertEquals("12m", ConnectionHistory.formatDuration(12 * 60_000L))
        assertEquals("1h", ConnectionHistory.formatDuration(60 * 60_000L))
        assertEquals("1h 23m", ConnectionHistory.formatDuration(83 * 60_000L))
        assertEquals("2d 3h", ConnectionHistory.formatDuration((2 * 24 + 3) * 60 * 60_000L))
    }
}
