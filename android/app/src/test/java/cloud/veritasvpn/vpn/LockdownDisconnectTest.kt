package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LockdownDisconnectTest {
    private val on = LockdownDisconnect.State.ON
    private val off = LockdownDisconnect.State.OFF
    private val unknown = LockdownDisconnect.State.UNKNOWN

    @Test
    fun liveServiceReportingBothSwitchesOnIsLockdownOn() {
        assertEquals(on, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Unreadable, true, true, null))
        assertEquals(on, LockdownDisconnect.resolve(null, true, true, false))
    }

    @Test
    fun settingsProvingOffWinsOverAStaleServiceOn() {
        assertEquals(off, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Off, true, true, true))
    }

    @Test
    fun settingsOnIsLockdownOnWithoutAService() {
        assertEquals(on, LockdownDisconnect.resolve(VpnKillSwitch.Sight.On, null, null, null))
    }

    @Test
    fun settingsOffIsLockdownOff() {
        assertEquals(off, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Off, null, null, true))
    }

    @Test
    fun unreadableSettingsFallBackToTheLastKnownState() {
        // Hidden Always-on package after a process restart, no live service.
        assertEquals(on, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Unreadable, null, null, true))
        assertEquals(off, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Unreadable, null, null, false))
        assertEquals(unknown, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Unreadable, null, null, null))
    }

    @Test
    fun lastKnownWinsOverAStaleServiceOffWhenSettingsAreUnreadable() {
        assertEquals(on, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Unreadable, false, false, true))
        assertEquals(off, LockdownDisconnect.resolve(VpnKillSwitch.Sight.Unreadable, false, false, null))
    }

    @Test
    fun rememberedValueOnlyChangesOnAProvenState() {
        assertEquals(true, LockdownDisconnect.remember(on, null))
        assertEquals(false, LockdownDisconnect.remember(off, true))
        assertEquals(true, LockdownDisconnect.remember(unknown, true))
        assertNull(LockdownDisconnect.remember(unknown, null))
    }

    @Test
    fun disconnectAsksFirstOnlyWhileConnectedUnderLockdown() {
        assertTrue(LockdownDisconnect.confirmBeforeDisconnect(connected = true, state = on))
        assertFalse(LockdownDisconnect.confirmBeforeDisconnect(connected = true, state = off))
        assertFalse(LockdownDisconnect.confirmBeforeDisconnect(connected = true, state = unknown))
        assertFalse(LockdownDisconnect.confirmBeforeDisconnect(connected = false, state = on))
    }

    @Test
    fun reconnectingTapUnderLockdownAlsoAsksFirst() {
        // The Dashboard Disconnect action is also offered while reconnecting.
        assertTrue(LockdownDisconnect.confirmBeforeDisconnect(connected = true, state = on))
    }

    @Test
    fun pausedNoticeShowsOnlyWhileDisconnectedUnderLockdown() {
        assertTrue(LockdownDisconnect.showPausedNotice(false, false, false, signedIn = true, state = on))
        assertFalse(LockdownDisconnect.showPausedNotice(true, false, false, signedIn = true, state = on))
        assertFalse(LockdownDisconnect.showPausedNotice(false, true, false, signedIn = true, state = on))
        assertFalse(LockdownDisconnect.showPausedNotice(false, false, true, signedIn = true, state = on))
        assertFalse(LockdownDisconnect.showPausedNotice(false, false, false, signedIn = false, state = on))
        assertFalse(LockdownDisconnect.showPausedNotice(false, false, false, signedIn = true, state = off))
        assertFalse(LockdownDisconnect.showPausedNotice(false, false, false, signedIn = true, state = unknown))
    }

    @Test
    fun widgetSubtitleOnlyWhileDisconnectedUnderLockdown() {
        assertTrue(LockdownDisconnect.widgetPausedSubtitle(WidgetState.Status.DISCONNECTED, on))
        assertFalse(LockdownDisconnect.widgetPausedSubtitle(WidgetState.Status.CONNECTED, on))
        assertFalse(LockdownDisconnect.widgetPausedSubtitle(WidgetState.Status.SIGNED_OUT, on))
        assertFalse(LockdownDisconnect.widgetPausedSubtitle(WidgetState.Status.DISCONNECTED, off))
    }
}
