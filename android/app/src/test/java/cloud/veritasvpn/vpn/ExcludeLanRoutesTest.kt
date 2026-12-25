package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

class ExcludeLanRoutesTest {
    private fun covers(ip: String): Boolean {
        val addr = InetAddress.getByName(ip)
        return VpnSettings.EXCLUDE_LAN_ALLOWED_IPS.any { cidr ->
            val (base, bits) = cidr.split("/")
            val net = InetAddress.getByName(base).address
            val a = addr.address
            val n = bits.toInt()
            var remaining = n
            var i = 0
            while (remaining > 0) {
                val mask = if (remaining >= 8) 0xFF else (0xFF shl (8 - remaining)) and 0xFF
                if ((net[i].toInt() and mask) != (a[i].toInt() and mask)) return@any false
                remaining -= 8
                i++
            }
            true
        }
    }

    @Test
    fun privateLanRangesStayOutsideTheTunnel() {
        for (ip in listOf("10.0.0.0", "10.1.2.3", "10.255.255.255", "172.16.0.0", "172.31.255.255", "192.168.0.1", "192.168.255.255")) {
            assertFalse(ip, covers(ip))
        }
    }

    @Test
    fun linkLocalMulticastAndBroadcastStayOutsideTheTunnel() {
        for (ip in listOf("169.254.0.0", "169.254.10.20", "169.254.255.255", "224.0.0.0", "224.0.0.251", "239.255.255.255", "255.255.255.255")) {
            assertFalse(ip, covers(ip))
        }
    }

    @Test
    fun publicAddressesStayInsideTheTunnel() {
        for (ip in listOf("1.1.1.1", "8.8.8.8", "9.255.255.255", "11.0.0.0", "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0", "192.167.255.255", "192.169.0.0", "223.255.255.255")) {
            assertTrue(ip, covers(ip))
        }
    }

    @Test
    fun prefixesAreCanonicalAndDoNotOverlap() {
        val nets = VpnSettings.EXCLUDE_LAN_ALLOWED_IPS.map { cidr ->
            val (base, bits) = cidr.split("/")
            val start = InetAddress.getByName(base).address.fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xFF) }
            val size = 1L shl (32 - bits.toInt())
            assertEquals(cidr, 0L, start % size)
            start to (start + size - 1)
        }.sortedBy { it.first }
        for (i in 1 until nets.size) {
            assertTrue(nets[i - 1].second < nets[i].first)
        }
    }

    @Test
    fun ipv6DefaultRouteIsNotReplacedByTheLanList() {
        assertTrue(VpnSettings.EXCLUDE_LAN_ALLOWED_IPS.none { it.contains(":") })
    }
}
