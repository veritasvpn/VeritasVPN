package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WifiAutoConnectTest {
    private val home = 101L
    private val cafe = 202L

    private fun input(
        enabled: Boolean = true,
        signedIn: Boolean = true,
        consent: Boolean = true,
        killSwitch: Boolean = true,
        sessionActive: Boolean = false,
        wifi: Set<Long> = setOf(home),
        suppressed: Set<Long> = emptySet(),
        last: Long? = null,
    ) = WifiAutoConnect.Input(
        enabled = enabled,
        signedIn = signedIn,
        vpnConsentGranted = consent,
        killSwitchOn = killSwitch,
        sessionActive = sessionActive,
        wifiHandles = wifi,
        suppressedHandles = suppressed,
        lastAutoConnectHandle = last,
    )

    @Test
    fun connectsOnWifiWhenNothingBlocks() {
        assertEquals(WifiAutoConnect.Decision.CONNECT, WifiAutoConnect.decide(input()))
    }

    @Test
    fun sameWifiAfterDisconnectDoesNotReconnect() {
        // User disconnected on home Wi-Fi; home Wi-Fi is still connected.
        assertEquals(
            WifiAutoConnect.Decision.SKIP_SAME_WIFI_AFTER_DISCONNECT,
            WifiAutoConnect.decide(input(wifi = setOf(home), suppressed = setOf(home))),
        )
    }

    @Test
    fun newWifiAfterDisconnectReconnects() {
        // Home Wi-Fi was remembered, but the phone is now on a different Wi-Fi.
        assertEquals(
            WifiAutoConnect.Decision.CONNECT,
            WifiAutoConnect.decide(input(wifi = setOf(cafe), suppressed = setOf(home))),
        )
    }

    @Test
    fun leavingWifiAndJoiningAgainIsANewNetwork() {
        // Remembered handle is dropped when that Wi-Fi is lost; the rejoin gets a new handle.
        val remembered = setOf(home)
        val stillThere = WifiAutoConnect.stillSuppressed(remembered, connectedWifi = emptySet())
        assertTrue(stillThere.isEmpty())
        val rejoined = 303L
        assertEquals(
            WifiAutoConnect.Decision.CONNECT,
            WifiAutoConnect.decide(input(wifi = setOf(rejoined), suppressed = stillThere)),
        )
    }

    @Test
    fun rememberedWifiStillConnectedStaysSuppressed() {
        assertEquals(setOf(home), WifiAutoConnect.stillSuppressed(setOf(home), setOf(home, cafe)))
    }

    @Test
    fun disconnectOnMobileDataThenJoiningWifiConnects() {
        assertEquals(
            WifiAutoConnect.Decision.CONNECT,
            WifiAutoConnect.decide(input(wifi = setOf(cafe), suppressed = emptySet())),
        )
    }

    @Test
    fun togglingOffStopsAutoConnect() {
        assertEquals(WifiAutoConnect.Decision.SKIP_DISABLED, WifiAutoConnect.decide(input(enabled = false)))
        assertEquals(
            WifiAutoConnect.Decision.SKIP_DISABLED,
            WifiAutoConnect.decide(input(enabled = false, wifi = setOf(cafe), suppressed = setOf(home))),
        )
    }

    @Test
    fun signedOutNeverConnects() {
        assertEquals(WifiAutoConnect.Decision.SKIP_SIGNED_OUT, WifiAutoConnect.decide(input(signedIn = false)))
    }

    @Test
    fun missingVpnConsentNeverConnects() {
        assertEquals(
            WifiAutoConnect.Decision.SKIP_NO_VPN_CONSENT,
            WifiAutoConnect.decide(input(consent = false)),
        )
    }

    @Test
    fun killSwitchOffNeverConnects() {
        assertEquals(
            WifiAutoConnect.Decision.SKIP_KILL_SWITCH_OFF,
            WifiAutoConnect.decide(input(killSwitch = false)),
        )
    }

    @Test
    fun activeSessionIsNotDisturbed() {
        assertEquals(
            WifiAutoConnect.Decision.SKIP_ALREADY_ACTIVE,
            WifiAutoConnect.decide(input(sessionActive = true)),
        )
    }

    @Test
    fun noWifiMeansNoConnect() {
        assertEquals(WifiAutoConnect.Decision.SKIP_NO_WIFI, WifiAutoConnect.decide(input(wifi = emptySet())))
    }

    @Test
    fun oneAttemptPerWifiNetwork() {
        assertEquals(
            WifiAutoConnect.Decision.SKIP_ALREADY_ATTEMPTED,
            WifiAutoConnect.decide(input(wifi = setOf(cafe), last = cafe)),
        )
        assertEquals(
            WifiAutoConnect.Decision.CONNECT,
            WifiAutoConnect.decide(input(wifi = setOf(home), last = cafe)),
        )
    }

    @Test
    fun attemptHandleIgnoresSuppressedWifi() {
        assertEquals(cafe, WifiAutoConnect.attemptHandle(setOf(home, cafe), setOf(home)))
        assertNull(WifiAutoConnect.attemptHandle(setOf(home), setOf(home)))
    }

    @Test
    fun autoConnectKeepsSavedTransportAndNeverSwitchesDirectStealth() {
        for (mode in StealthMode.values()) {
            assertEquals(mode.stored(), WifiAutoConnect.transportForAutoConnect(mode))
        }
        assertEquals("stealth", WifiAutoConnect.transportForAutoConnect(StealthMode.STEALTH))
        assertEquals("auto", WifiAutoConnect.transportForAutoConnect(StealthMode.AUTO))
        assertEquals("udp", WifiAutoConnect.transportForAutoConnect(StealthMode.UDP))
    }

    @Test
    fun handlesRoundTripThroughStorage() {
        val handles = setOf(home, cafe, 9_223_372_036_854_775_000L)
        assertEquals(handles, WifiAutoConnect.decodeHandles(WifiAutoConnect.encodeHandles(handles)))
        assertTrue(WifiAutoConnect.decodeHandles(null).isEmpty())
        assertTrue(WifiAutoConnect.decodeHandles("").isEmpty())
        assertEquals(setOf(home), WifiAutoConnect.decodeHandles("101,junk"))
    }
}

class KillSwitchStatusTest {
    @Test
    fun liveServiceBothOnIsOn() {
        val s = KillSwitchStatus.from(true to true, VpnKillSwitch.Sight.On)
        assertEquals(KillSwitchStatus.Overall.ON, s.overall)
        assertEquals(KillSwitchStatus.Switch.ON, s.alwaysOn)
        assertEquals(KillSwitchStatus.Switch.ON, s.lockdown)
    }

    @Test
    fun liveServiceAlwaysOnButNoLockdownIsPartlyOn() {
        val s = KillSwitchStatus.from(true to false, null)
        assertEquals(KillSwitchStatus.Overall.ALWAYS_ON_ONLY, s.overall)
        assertEquals(KillSwitchStatus.Switch.OFF, s.lockdown)
    }

    @Test
    fun liveServiceAlwaysOnOffIsOff() {
        val s = KillSwitchStatus.from(false to false, VpnKillSwitch.Sight.Off)
        assertEquals(KillSwitchStatus.Overall.OFF, s.overall)
    }

    @Test
    fun liveServiceDisagreeingWithSettingsIsNotClaimedOn() {
        val s = KillSwitchStatus.from(true to true, VpnKillSwitch.Sight.Off)
        assertEquals(KillSwitchStatus.Overall.CHECK_SETTINGS, s.overall)
    }

    @Test
    fun noServiceReadNeverReportsOff() {
        for (sight in listOf(VpnKillSwitch.Sight.Off, VpnKillSwitch.Sight.Unreadable, null)) {
            val s = KillSwitchStatus.from(null, sight)
            assertEquals(KillSwitchStatus.Overall.CHECK_SETTINGS, s.overall)
            assertEquals(KillSwitchStatus.Switch.UNKNOWN, s.alwaysOn)
            assertEquals(KillSwitchStatus.Switch.UNKNOWN, s.lockdown)
            assertFalse(s.overall == KillSwitchStatus.Overall.OFF)
        }
    }

    @Test
    fun noServiceReadButSettingsProveOnIsOn() {
        val s = KillSwitchStatus.from(null, VpnKillSwitch.Sight.On)
        assertEquals(KillSwitchStatus.Overall.ON, s.overall)
    }
}

class TileDecisionsTest {
    @Test
    fun tapDisconnectsWhenSessionActive() {
        assertEquals(
            TileDecisions.Tap.DISCONNECT,
            TileDecisions.tap(sessionActive = true, transitionRunning = false, signedIn = true, vpnConsentGranted = true, killSwitchOn = true),
        )
    }

    @Test
    fun tapConnectsWhenEveryGatePasses() {
        assertEquals(
            TileDecisions.Tap.CONNECT,
            TileDecisions.tap(sessionActive = false, transitionRunning = false, signedIn = true, vpnConsentGranted = true, killSwitchOn = true),
        )
    }

    @Test
    fun tapOpensAppWhenSignedOutOrConsentOrKillSwitchMissing() {
        assertEquals(TileDecisions.Tap.OPEN_APP, TileDecisions.tap(false, false, signedIn = false, vpnConsentGranted = true, killSwitchOn = true))
        assertEquals(TileDecisions.Tap.OPEN_APP, TileDecisions.tap(false, false, signedIn = true, vpnConsentGranted = false, killSwitchOn = true))
        assertEquals(TileDecisions.Tap.OPEN_APP, TileDecisions.tap(false, false, signedIn = true, vpnConsentGranted = true, killSwitchOn = false))
    }

    @Test
    fun lookReflectsSessionAndSignIn() {
        assertEquals(TileDecisions.Look.ACTIVE, TileDecisions.look(sessionActive = true, signedIn = true))
        assertEquals(TileDecisions.Look.INACTIVE, TileDecisions.look(sessionActive = false, signedIn = true))
        assertEquals(TileDecisions.Look.UNAVAILABLE, TileDecisions.look(sessionActive = false, signedIn = false))
    }
}
