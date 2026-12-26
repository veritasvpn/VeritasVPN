package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetStateTest {
    @Test
    fun connectedShowsDisconnectAndLocation() {
        val m = WidgetState.model(
            sessionActive = true,
            signedIn = true,
            vpnConsentGranted = true,
            killSwitchOn = true,
            weeklyAdsAndTrackers = 12,
        )
        assertEquals(WidgetState.Status.CONNECTED, m.status)
        assertEquals(WidgetState.Action.DISCONNECT, m.action)
        assertTrue(m.showLocation)
        assertEquals(12L, m.weeklyBlocked)
    }

    @Test
    fun disconnectedWithAllGatesConnects() {
        val m = WidgetState.model(false, signedIn = true, vpnConsentGranted = true, killSwitchOn = true, weeklyAdsAndTrackers = 0)
        assertEquals(WidgetState.Status.DISCONNECTED, m.status)
        assertEquals(WidgetState.Action.CONNECT, m.action)
        assertFalse(m.showLocation)
        assertEquals(0L, m.weeklyBlocked)
    }

    @Test
    fun missingSignInConsentOrKillSwitchOpensTheApp() {
        val signedOut = WidgetState.model(false, signedIn = false, vpnConsentGranted = true, killSwitchOn = true, weeklyAdsAndTrackers = 5)
        assertEquals(WidgetState.Status.SIGNED_OUT, signedOut.status)
        assertEquals(WidgetState.Action.OPEN_APP, signedOut.action)
        assertNull(signedOut.weeklyBlocked)

        val noConsent = WidgetState.model(false, signedIn = true, vpnConsentGranted = false, killSwitchOn = true, weeklyAdsAndTrackers = 5)
        assertEquals(WidgetState.Action.OPEN_APP, noConsent.action)

        val noKillSwitch = WidgetState.model(false, signedIn = true, vpnConsentGranted = true, killSwitchOn = false, weeklyAdsAndTrackers = 5)
        assertEquals(WidgetState.Action.OPEN_APP, noKillSwitch.action)
    }

    @Test
    fun widgetActionMatchesTileDecision() {
        for (active in listOf(false, true)) {
            for (signedIn in listOf(false, true)) {
                for (consent in listOf(false, true)) {
                    for (kill in listOf(false, true)) {
                        val tile = TileDecisions.tap(active, false, signedIn, consent, kill)
                        val widget = WidgetState.model(active, signedIn, consent, kill, null).action
                        val expected = when (tile) {
                            TileDecisions.Tap.DISCONNECT -> WidgetState.Action.DISCONNECT
                            TileDecisions.Tap.CONNECT -> WidgetState.Action.CONNECT
                            else -> WidgetState.Action.OPEN_APP
                        }
                        assertEquals("active=" + active + " signedIn=" + signedIn, expected, widget)
                    }
                }
            }
        }
    }

    @Test
    fun weeklyCountIsAdsPlusTrackers() {
        val blocks = ShieldBlocks(
            week = ShieldCategoryCounts(ads = 7, trackers = 5, malware = 100),
        )
        assertEquals(12L, WidgetState.weeklyAdsAndTrackers(blocks))
        assertNull(WidgetState.weeklyAdsAndTrackers(null))
    }

    @Test
    fun disconnectedUnderLockdownShowsPausedSubtitle() {
        val m = WidgetState.model(
            sessionActive = false,
            signedIn = true,
            vpnConsentGranted = true,
            killSwitchOn = true,
            weeklyAdsAndTrackers = 3,
            lockdown = LockdownDisconnect.State.ON,
        )
        assertEquals(WidgetState.Status.DISCONNECTED, m.status)
        assertTrue(m.showLockdownPaused)
        assertFalse(m.showLocation)
    }

    @Test
    fun connectedOrLockdownOffHidesPausedSubtitle() {
        val connected = WidgetState.model(true, true, true, true, 3, LockdownDisconnect.State.ON)
        assertFalse(connected.showLockdownPaused)
        assertTrue(connected.showLocation)

        val off = WidgetState.model(false, true, true, false, 3, LockdownDisconnect.State.OFF)
        assertFalse(off.showLockdownPaused)

        val legacy = WidgetState.model(false, true, true, true, 3)
        assertFalse(legacy.showLockdownPaused)
    }
}
