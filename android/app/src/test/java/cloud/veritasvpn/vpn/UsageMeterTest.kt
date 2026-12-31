package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate

class UsageMeterTest {

    @Test
    fun accumulatesSamplesWithinSameDayAndMonth() {
        val day = LocalDate.of(2026, 12, 30)
        var state = UsageMeter.State()
        state = UsageMeter.recordSample(state, rxBytes = 1_000L, txBytes = 400L, today = day)
        state = UsageMeter.recordSample(state, rxBytes = 3_500L, txBytes = 900L, today = day)

        val summary = UsageMeter.summary(state, day)
        assertEquals(3_500L, summary.today.rxBytes)
        assertEquals(900L, summary.today.txBytes)
        assertEquals(4_400L, summary.today.totalBytes)
        assertEquals(3_500L, summary.month.rxBytes)
        assertEquals(900L, summary.month.txBytes)
    }

    @Test
    fun handlesCounterResetOnReconnect() {
        val day = LocalDate.of(2026, 12, 30)
        var state = UsageMeter.State()
        state = UsageMeter.recordSample(state, rxBytes = 5_000L, txBytes = 2_000L, today = day)
        // Tunnel rebuilt and counters restarted at a lower value
        state = UsageMeter.recordSample(state, rxBytes = 1_200L, txBytes = 300L, today = day)
        state = UsageMeter.recordSample(state, rxBytes = 2_000L, txBytes = 800L, today = day)

        val summary = UsageMeter.summary(state, day)
        assertEquals(7_000L, summary.today.rxBytes)
        assertEquals(2_800L, summary.today.txBytes)
    }

    @Test
    fun handlesSessionEndAndNextSession() {
        val day = LocalDate.of(2026, 12, 30)
        var state = UsageMeter.State()
        state = UsageMeter.recordSample(state, rxBytes = 10_000L, txBytes = 5_000L, today = day)
        state = UsageMeter.onSessionEnded(state)
        state = UsageMeter.recordSample(state, rxBytes = 10_000L, txBytes = 5_000L, today = day)

        val summary = UsageMeter.summary(state, day)
        assertEquals(20_000L, summary.today.rxBytes)
        assertEquals(10_000L, summary.today.txBytes)
    }

    @Test
    fun rollsOverAcrossDayAndMonthBoundary() {
        val dec31 = LocalDate.of(2026, 12, 31)
        val jan01 = LocalDate.of(2027, 1, 1)
        var state = UsageMeter.State()
        state = UsageMeter.recordSample(state, rxBytes = 4_000L, txBytes = 1_000L, today = dec31)
        // Same tunnel crosses midnight into new year/month
        state = UsageMeter.recordSample(state, rxBytes = 6_500L, txBytes = 1_500L, today = jan01)

        val decSummary = UsageMeter.summary(state, dec31)
        assertEquals(4_000L, decSummary.today.rxBytes)
        assertEquals(4_000L, decSummary.month.rxBytes)

        val janSummary = UsageMeter.summary(state, jan01)
        assertEquals(2_500L, janSummary.today.rxBytes)
        assertEquals(500L, janSummary.today.txBytes)
        assertEquals(2_500L, janSummary.month.rxBytes)
        assertEquals(500L, janSummary.month.txBytes)
    }

    @Test
    fun prunesTo12MonthsAnd31Days() {
        var state = UsageMeter.State()
        var date = LocalDate.of(2025, 1, 15)
        repeat(15) { i ->
            state = UsageMeter.onSessionEnded(state)
            state = UsageMeter.recordSample(state, rxBytes = (i + 1) * 100L, txBytes = 10L, today = date)
            date = date.plusMonths(1)
        }
        assertEquals(UsageMeter.MAX_MONTHS, state.months.size)

        var day = LocalDate.of(2026, 1, 1)
        repeat(40) {
            state = UsageMeter.onSessionEnded(state)
            state = UsageMeter.recordSample(state, rxBytes = 100L, txBytes = 10L, today = day)
            day = day.plusDays(1)
        }
        assertEquals(UsageMeter.MAX_DAYS, state.days.size)
    }

    @Test
    fun serializationRoundTripAndCorruptInput() {
        val day = LocalDate.of(2026, 12, 30)
        val state = UsageMeter.recordSample(UsageMeter.State(), rxBytes = 8_192L, txBytes = 2_048L, today = day)
        val parsed = UsageMeter.deserialize(UsageMeter.serialize(state))
        assertEquals(state.months, parsed.months)
        assertEquals(state.days, parsed.days)
        assertEquals(UsageMeter.State(), UsageMeter.deserialize("not-json"))
        assertEquals(UsageMeter.State(), UsageMeter.deserialize(null))
    }
}
