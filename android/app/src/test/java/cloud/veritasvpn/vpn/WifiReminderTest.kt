package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.File

class WifiReminderTest {

    @Test
    fun skipsWhenDisabled() {
        val decision = WifiReminder.decide(
            enabled = false,
            vpnConnectedOrConnecting = false,
            activeWifiHandles = setOf(101L),
            alreadyNotifiedHandles = emptySet(),
        )
        assertEquals(WifiReminder.Decision.SKIP_DISABLED, decision)
    }

    @Test
    fun skipsWhenVpnAlreadyConnectedOrConnecting() {
        val decision = WifiReminder.decide(
            enabled = true,
            vpnConnectedOrConnecting = true,
            activeWifiHandles = setOf(101L),
            alreadyNotifiedHandles = emptySet(),
        )
        assertEquals(WifiReminder.Decision.SKIP_CONNECTED, decision)
    }

    @Test
    fun skipsWhenNoWifiIsActive() {
        val decision = WifiReminder.decide(
            enabled = true,
            vpnConnectedOrConnecting = false,
            activeWifiHandles = emptySet(),
            alreadyNotifiedHandles = emptySet(),
        )
        assertEquals(WifiReminder.Decision.SKIP_NO_WIFI, decision)
    }

    @Test
    fun showsOncePerWifiJoin() {
        val first = WifiReminder.decide(
            enabled = true,
            vpnConnectedOrConnecting = false,
            activeWifiHandles = setOf(202L),
            alreadyNotifiedHandles = emptySet(),
        )
        assertEquals(WifiReminder.Decision.SHOW, first)

        val second = WifiReminder.decide(
            enabled = true,
            vpnConnectedOrConnecting = false,
            activeWifiHandles = setOf(202L),
            alreadyNotifiedHandles = setOf(202L),
        )
        assertEquals(WifiReminder.Decision.SKIP_ALREADY_SHOWN, second)

        val nextNetwork = WifiReminder.decide(
            enabled = true,
            vpnConnectedOrConnecting = false,
            activeWifiHandles = setOf(303L),
            alreadyNotifiedHandles = setOf(202L),
        )
        assertEquals(WifiReminder.Decision.SHOW, nextNetwork)
    }

    @Test
    fun decisionEnumContainsNoConnectOrSwitchAction() {
        val names = WifiReminder.Decision.entries.map { it.name.uppercase() }
        assertFalse(names.any { it.contains("CONNECT") && !it.startsWith("SKIP_") })
        assertFalse(names.any { it.contains("SWITCH") })
    }

    @Test
    fun reminderSourceNeverReferencesConnectPathsOrLocationPermissions() {
        val candidates = listOf(
            File("src/main/java/cloud/veritasvpn/vpn/WifiReminder.kt"),
            File("app/src/main/java/cloud/veritasvpn/vpn/WifiReminder.kt"),
        )
        val sourceFile = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate WifiReminder.kt for static safety check")
        val source = sourceFile.readText()
        val forbidden = listOf(
            "requestWifiAutoConnect",
            "ACTION_CONNECT",
            "WifiAutoConnect",
            "establishTunnel",
            "switchToStealth",
            "ACCESS_FINE_LOCATION",
            "ACCESS_COARSE_LOCATION",
            "NEARBY_WIFI_DEVICES",
        )
        for (token in forbidden) {
            assertFalse("WifiReminder.kt must never reference $token", source.contains(token))
        }
    }
}
