package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SplitTunnelPresetsTest {

    private val selfPkg = "cloud.veritasvpn"

    @Test
    fun allThroughVpnClearsListsAndUsesExcludeMode() {
        val outcome = SplitTunnelPresets.apply(
            preset = SplitTunnelPreset.ALL_THROUGH_VPN,
            installedPackages = setOf("com.android.chrome", "py.com.itau.nmb.android", selfPkg),
            selfPackageName = selfPkg,
            currentBypass = setOf("py.com.itau.nmb.android"),
            currentInclude = setOf("com.android.chrome"),
        )
        assertTrue(outcome is SplitTunnelPresetOutcome.Applied)
        val applied = outcome as SplitTunnelPresetOutcome.Applied
        assertEquals(SplitTunnelMode.EXCLUDE, applied.mode)
        assertTrue(applied.bypassApps.isEmpty())
        assertTrue(applied.includeApps.isEmpty())
    }

    @Test
    fun onlyBrowserSelectsInstalledBrowsersInIncludeMode() {
        val outcome = SplitTunnelPresets.apply(
            preset = SplitTunnelPreset.ONLY_BROWSER,
            installedPackages = setOf("com.android.chrome", "org.mozilla.firefox", "com.example.chat", selfPkg),
            selfPackageName = selfPkg,
            currentBypass = emptySet(),
            currentInclude = emptySet(),
        )
        val applied = outcome as SplitTunnelPresetOutcome.Applied
        assertEquals(SplitTunnelMode.INCLUDE, applied.mode)
        assertEquals(setOf("com.android.chrome", "org.mozilla.firefox"), applied.includeApps)
        assertEquals(2, applied.matchedCount)
        assertFalse(selfPkg in applied.includeApps)
    }

    @Test
    fun onlyBrowserWithNoInstalledBrowserReturnsNoMatch() {
        val outcome = SplitTunnelPresets.apply(
            preset = SplitTunnelPreset.ONLY_BROWSER,
            installedPackages = setOf("com.example.notes", selfPkg),
            selfPackageName = selfPkg,
            currentBypass = emptySet(),
            currentInclude = emptySet(),
        )
        assertEquals(
            SplitTunnelPresetOutcome.NoMatchingAppsInstalled(SplitTunnelMode.INCLUDE),
            outcome,
        )
    }

    @Test
    fun bankingOutsideSelectsInstalledVerifiedBanksInExcludeMode() {
        val outcome = SplitTunnelPresets.apply(
            preset = SplitTunnelPreset.BANKING_OUTSIDE,
            installedPackages = setOf(
                "py.com.itau.nmb.android",
                "py.com.elcomercio.retailbanking",
                "com.android.chrome",
                selfPkg,
            ),
            selfPackageName = selfPkg,
            currentBypass = emptySet(),
            currentInclude = emptySet(),
        )
        val applied = outcome as SplitTunnelPresetOutcome.Applied
        assertEquals(SplitTunnelMode.EXCLUDE, applied.mode)
        assertEquals(setOf("py.com.itau.nmb.android", "py.com.elcomercio.retailbanking"), applied.bypassApps)
        assertEquals(2, applied.matchedCount)
        assertFalse(selfPkg in applied.bypassApps)
    }

    @Test
    fun bankingOutsideWithNoInstalledBanksReturnsNoMatch() {
        val outcome = SplitTunnelPresets.apply(
            preset = SplitTunnelPreset.BANKING_OUTSIDE,
            installedPackages = setOf("com.android.chrome", selfPkg),
            selfPackageName = selfPkg,
            currentBypass = emptySet(),
            currentInclude = emptySet(),
        )
        assertEquals(
            SplitTunnelPresetOutcome.NoMatchingAppsInstalled(SplitTunnelMode.EXCLUDE),
            outcome,
        )
    }

    @Test
    fun presetNeverIncludesSelfPackage() {
        val fakeSelf = "com.android.chrome"
        val outcome = SplitTunnelPresets.apply(
            preset = SplitTunnelPreset.ONLY_BROWSER,
            installedPackages = setOf("com.android.chrome", "org.mozilla.firefox"),
            selfPackageName = fakeSelf,
            currentBypass = emptySet(),
            currentInclude = emptySet(),
        )
        val applied = outcome as SplitTunnelPresetOutcome.Applied
        assertEquals(setOf("org.mozilla.firefox"), applied.includeApps)
        assertFalse(fakeSelf in applied.includeApps)
    }

    @Test
    fun emptyIncludeRulesFallBackToFullTunnel() {
        val rules = SplitTunnelPolicy.tunnelRules(
            mode = SplitTunnelMode.INCLUDE,
            bypassApps = emptySet(),
            includeApps = emptySet(),
            ownPackage = selfPkg,
            isInstalled = { true },
        )
        assertTrue(rules.allowed.isEmpty())
        assertTrue(rules.fellBackToFullTunnel)
    }
}
