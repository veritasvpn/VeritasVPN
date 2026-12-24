package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShieldControlTest {
    private val t0 = 1_800_000_000_000L
    private val custom = ShieldPolicy(blockMalicious = true, blockAds = true, blockAdult = true, blockTrackers = false)

    private fun fresh(live: ShieldPolicy = ShieldPolicy()) = ShieldControlState(
        live = live,
        saved = null,
        masterOff = false,
        pausedUntilEpochMs = 0L,
        syncPending = false,
    )

    @Test
    fun masterOffSavesMixAndMasterOnRestoresIt() {
        val off = ShieldControl.setMaster(fresh(custom), false, t0)
        assertTrue(off.changed)
        assertEquals(ShieldControl.ALL_OFF, off.state.live)
        assertEquals(custom, off.state.saved)
        assertEquals(ShieldMode.OFF, off.state.mode(t0))
        assertEquals(ShieldControl.ALL_OFF, off.syncPolicy)

        val on = ShieldControl.setMaster(off.state, true, t0 + 5_000)
        assertEquals(custom, on.state.live)
        assertEquals(ShieldMode.ON, on.state.mode(t0 + 5_000))
        assertEquals(custom, on.syncPolicy)
    }

    @Test
    fun masterOnWithoutSavedMixUsesDefaults() {
        val off = fresh(ShieldControl.ALL_OFF).copy(masterOff = true)
        val on = ShieldControl.setMaster(off, true, t0)
        assertEquals(ShieldPolicy(), on.state.live)
        assertTrue(on.state.live.blockMalicious)
        assertTrue(on.state.live.blockTrackers)
    }

    @Test
    fun masterOnWithSavedAllOffMixUsesDefaults() {
        val off = fresh(ShieldControl.ALL_OFF).copy(masterOff = true, saved = ShieldControl.ALL_OFF)
        assertEquals(ShieldPolicy(), ShieldControl.setMaster(off, true, t0).state.live)
    }

    @Test
    fun pauseSavesMixTurnsFilteringOffAndSetsTenMinuteDeadline() {
        val paused = ShieldControl.pause(fresh(custom), t0)
        assertEquals(custom, paused.state.saved)
        assertEquals(ShieldControl.ALL_OFF, paused.state.live)
        assertEquals(t0 + 10 * 60 * 1000L, paused.state.pausedUntilEpochMs)
        assertEquals(ShieldMode.PAUSED, paused.state.mode(t0))
        assertEquals(ShieldControl.ALL_OFF, paused.syncPolicy)
    }

    @Test
    fun pauseDoesNothingWhenShieldIsOff() {
        val off = ShieldControl.setMaster(fresh(custom), false, t0).state
        val attempt = ShieldControl.pause(off, t0)
        assertFalse(attempt.changed)
        assertEquals(0L, attempt.state.pausedUntilEpochMs)
    }

    @Test
    fun pauseSurvivesRestartAndExpiresAfterTenMinutes() {
        // Stored state as it would be read back after process death.
        val stored = ShieldControl.pause(fresh(custom), t0).state.copy()
        val beforeEnd = ShieldControl.reconcileExpiry(stored, t0 + 9 * 60 * 1000L)
        assertFalse(beforeEnd.changed)
        assertEquals(ShieldMode.PAUSED, beforeEnd.state.mode(t0 + 9 * 60 * 1000L))

        val restartAfterEnd = ShieldControl.reconcileExpiry(stored, t0 + 10 * 60 * 1000L + 60_000L)
        assertTrue(restartAfterEnd.changed)
        assertEquals(custom, restartAfterEnd.state.live)
        assertEquals(0L, restartAfterEnd.state.pausedUntilEpochMs)
        assertTrue(restartAfterEnd.state.syncPending)
        assertEquals(ShieldMode.ON, restartAfterEnd.state.mode(t0 + 11 * 60 * 1000L))
    }

    @Test
    fun manualResumeRestoresSavedMixAndCancelsPause() {
        val paused = ShieldControl.pause(fresh(custom), t0).state
        val resumed = ShieldControl.resume(paused, t0 + 60_000L)
        assertEquals(custom, resumed.state.live)
        assertEquals(0L, resumed.state.pausedUntilEpochMs)
        assertEquals(ShieldMode.ON, resumed.state.mode(t0 + 60_000L))
    }

    @Test
    fun masterOnWhilePausedResumes() {
        val paused = ShieldControl.pause(fresh(custom), t0).state
        val on = ShieldControl.setMaster(paused, true, t0 + 1_000L)
        assertEquals(custom, on.state.live)
        assertEquals(0L, on.state.pausedUntilEpochMs)
    }

    @Test
    fun masterOffWhilePausedStaysOffAndKeepsMix() {
        val paused = ShieldControl.pause(fresh(custom), t0).state
        val off = ShieldControl.setMaster(paused, false, t0 + 1_000L)
        assertEquals(ShieldMode.OFF, off.state.mode(t0 + 20 * 60 * 1000L))
        assertEquals(custom, ShieldControl.setMaster(off.state, true, t0 + 2_000L).state.live)
    }

    @Test
    fun categoryOnWhileOffReEnablesShield() {
        val off = ShieldControl.setMaster(fresh(custom), false, t0).state
        val next = ShieldControl.ALL_OFF.copy(blockAds = true)
        val t = ShieldControl.setCategories(off, next, t0 + 1_000L)
        assertEquals(next, t.state.live)
        assertEquals(ShieldMode.ON, t.state.mode(t0 + 1_000L))
        // Later master off/on restores the new selection.
        val offAgain = ShieldControl.setMaster(t.state, false, t0 + 2_000L).state
        assertEquals(next, ShieldControl.setMaster(offAgain, true, t0 + 3_000L).state.live)
    }

    @Test
    fun categoryOnWhilePausedReEnablesShieldAndCancelsPause() {
        val paused = ShieldControl.pause(fresh(custom), t0).state
        val next = ShieldControl.ALL_OFF.copy(blockTrackers = true)
        val t = ShieldControl.setCategories(paused, next, t0 + 1_000L)
        assertEquals(next, t.state.live)
        assertEquals(0L, t.state.pausedUntilEpochMs)
        assertEquals(ShieldMode.ON, t.state.mode(t0 + 1_000L))
        // The cancelled pause must not come back later.
        assertFalse(ShieldControl.reconcileExpiry(t.state, t0 + 30 * 60 * 1000L).changed)
    }

    @Test
    fun turningOffLastCategoryTurnsShieldOffAndKeepsMix() {
        val onlyAds = ShieldPolicy(blockMalicious = false, blockAds = true, blockAdult = false, blockTrackers = false)
        val t = ShieldControl.setCategories(fresh(onlyAds), ShieldControl.ALL_OFF, t0)
        assertEquals(ShieldMode.OFF, t.state.mode(t0))
        assertEquals(onlyAds, ShieldControl.setMaster(t.state, true, t0 + 1).state.live)
    }

    @Test
    fun categoryChangeWhileOnUpdatesSavedMix() {
        val t = ShieldControl.setCategories(fresh(), custom, t0)
        assertEquals(custom, t.state.saved)
        val off = ShieldControl.setMaster(t.state, false, t0 + 1).state
        assertEquals(custom, ShieldControl.setMaster(off, true, t0 + 2).state.live)
    }

    @Test
    fun categoryActionAfterExpiryStartsFromRestoredMix() {
        val paused = ShieldControl.pause(fresh(custom), t0).state
        val later = t0 + 11 * 60 * 1000L
        val next = custom.copy(blockAds = false)
        val t = ShieldControl.setCategories(paused, next, later)
        assertEquals(next, t.state.live)
        assertEquals(0L, t.state.pausedUntilEpochMs)
    }

    @Test
    fun countdownFormatsMinutesAndSeconds() {
        assertEquals("10:00", ShieldControl.formatRemaining(600_000L))
        assertEquals("9:42", ShieldControl.formatRemaining(581_100L))
        assertEquals("0:01", ShieldControl.formatRemaining(1L))
        assertEquals("0:00", ShieldControl.formatRemaining(0L))
    }
}
