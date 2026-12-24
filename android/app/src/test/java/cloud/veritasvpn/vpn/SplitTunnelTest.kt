package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File

class SplitTunnelTest {
    private val own = "cloud.veritasvpn.play"
    private val mail = "com.example.mail"
    private val bank = "com.example.bank"
    private val gone = "com.example.uninstalled"
    private val allInstalled: (String) -> Boolean = { it != gone }

    private fun rules(
        mode: SplitTunnelMode,
        bypass: Set<String> = emptySet(),
        include: Set<String> = emptySet(),
        installed: (String) -> Boolean = allInstalled,
    ) = SplitTunnelPolicy.tunnelRules(mode, bypass, include, own, installed)

    private class FakeBuilder {
        val allowed = mutableListOf<String>()
        val disallowed = mutableListOf<String>()
        fun allow(app: String) {
            if (app == "com.example.uninstalled") throw IllegalArgumentException("not found")
            check(disallowed.isEmpty()) { "mixed" }
            allowed += app
        }
        fun disallow(app: String) {
            if (app == "com.example.uninstalled") throw IllegalArgumentException("not found")
            check(allowed.isEmpty()) { "mixed" }
            disallowed += app
        }
    }

    // Mode persistence and backward compatibility

    @Test
    fun missingOrUnknownModeIsExclude() {
        assertEquals(SplitTunnelMode.EXCLUDE, SplitTunnelMode.fromStored(null))
        assertEquals(SplitTunnelMode.EXCLUDE, SplitTunnelMode.fromStored(""))
        assertEquals(SplitTunnelMode.EXCLUDE, SplitTunnelMode.fromStored("exclude"))
        assertEquals(SplitTunnelMode.EXCLUDE, SplitTunnelMode.fromStored("garbage"))
        assertEquals(SplitTunnelMode.INCLUDE, SplitTunnelMode.fromStored("include"))
        assertEquals(SplitTunnelMode.INCLUDE, SplitTunnelMode.fromStored(" Include "))
    }

    @Test
    fun storedModeRoundTrips() {
        for (mode in SplitTunnelMode.entries) {
            assertEquals(mode, SplitTunnelMode.fromStored(mode.stored()))
        }
    }

    @Test
    fun settingsDefaultToExcludeAndKeepBypassListSeparate() {
        val settings = kotlinSource("VpnSettings.kt")
        assertTrue(settings.contains("KEY_SPLIT_MODE = \"split_mode\""))
        assertTrue(settings.contains("KEY_INCLUDE_APPS = \"include_apps\""))
        assertTrue(settings.contains("KEY_BYPASS_APPS = \"bypass_apps\""))
        assertTrue(settings.contains("SplitTunnelMode.fromStored(prefs(context).getString(KEY_SPLIT_MODE, null))"))
    }

    @Test
    fun existingUsersKeepExcludeBehaviorAndBypassList() {
        val r = rules(SplitTunnelMode.fromStored(null), bypass = setOf(mail, bank))
        assertEquals(setOf(mail, bank), r.disallowed.toSet())
        assertTrue(r.allowed.isEmpty())
        assertFalse(r.fellBackToFullTunnel)
        assertEquals("ExcludedApplications = " + r.disallowed.joinToString(", "), SplitTunnelPolicy.configLine(r))
    }

    @Test
    fun excludeModeWithNoBypassAppsWritesNoAppLine() {
        assertNull(SplitTunnelPolicy.configLine(rules(SplitTunnelMode.EXCLUDE)))
    }

    // Mutually exclusive builder application

    @Test
    fun includeOnlyUsesAllowedListOnly() {
        val r = rules(SplitTunnelMode.INCLUDE, bypass = setOf(bank), include = setOf(mail))
        assertEquals(listOf(own, mail).sorted(), r.allowed)
        assertTrue(r.disallowed.isEmpty())
        val b = FakeBuilder()
        SplitTunnelPolicy.apply(r, b::allow, b::disallow)
        assertEquals(listOf(own, mail).sorted(), b.allowed)
        assertTrue(b.disallowed.isEmpty())
        assertEquals("IncludedApplications = " + r.allowed.joinToString(", "), SplitTunnelPolicy.configLine(r))
    }

    @Test
    fun excludeUsesDisallowedListOnly() {
        val r = rules(SplitTunnelMode.EXCLUDE, bypass = setOf(bank), include = setOf(mail))
        val b = FakeBuilder()
        SplitTunnelPolicy.apply(r, b::allow, b::disallow)
        assertEquals(listOf(bank), b.disallowed)
        assertTrue(b.allowed.isEmpty())
    }

    @Test
    fun rulesRejectMixedLists() {
        var threw = false
        try {
            SplitTunnelRules(allowed = listOf(mail), disallowed = listOf(bank))
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue(threw)
    }

    @Test
    fun configNeverContainsBothAppLines() {
        val session = kotlinSource("WireGuardSession.kt")
        assertTrue(session.contains("SplitTunnelPolicy.configLine(splitRules)"))
        assertFalse(session.contains("appendLine(\"ExcludedApplications"))
        assertFalse(session.contains("appendLine(\"IncludedApplications"))
        for (mode in SplitTunnelMode.entries) {
            val line = SplitTunnelPolicy.configLine(rules(mode, bypass = setOf(bank), include = setOf(mail))).orEmpty()
            assertFalse(line.contains("IncludedApplications") && line.contains("ExcludedApplications"))
        }
    }

    @Test
    fun generatedConfigParsesWithOnlyOneList() {
        val base = """
            [Interface]
            PrivateKey = AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=
            Address = 10.0.0.2/32
        """.trimIndent()
        val include = rules(SplitTunnelMode.INCLUDE, include = setOf(mail))
        val parsed = com.wireguard.config.Config.parse(
            ByteArrayInputStream((base + "\n" + SplitTunnelPolicy.configLine(include) + "\n").toByteArray()),
        )
        assertEquals(setOf(own, mail), parsed.getInterface().includedApplications)
        assertTrue(parsed.getInterface().excludedApplications.isEmpty())
    }

    @Test
    fun serviceNeverMixesListsOnTheBuilder() {
        val open = slice(kotlinSource("VeritasVpnService.kt"), "private fun openInterface(", "private fun applyIncludeOnly(")
        assertTrue(open.contains("if (included.isNotEmpty() && excluded.isEmpty())"))
        assertTrue(open.contains("applyIncludeOnly(builder, included)"))
        assertTrue(open.contains("builder.addDisallowedApplication(app)"))
        assertFalse(open.contains("builder.addAllowedApplication(app)"))
    }

    // Empty-list safety guard

    @Test
    fun includeOnlyWithNoAppsFallsBackToFullTunnel() {
        val r = rules(SplitTunnelMode.INCLUDE, include = emptySet())
        assertTrue(r.fellBackToFullTunnel)
        assertTrue(r.allowed.isEmpty())
        assertTrue(r.disallowed.isEmpty())
        assertNull(SplitTunnelPolicy.configLine(r))
        val b = FakeBuilder()
        SplitTunnelPolicy.apply(r, b::allow, b::disallow)
        assertTrue(b.allowed.isEmpty())
        assertTrue(b.disallowed.isEmpty())
    }

    @Test
    fun includeOnlyWithOnlyUninstalledAppsFallsBackToFullTunnel() {
        val r = rules(SplitTunnelMode.INCLUDE, include = setOf(gone))
        assertTrue(r.fellBackToFullTunnel)
        assertTrue(r.allowed.isEmpty())
    }

    @Test
    fun includeOnlyWithOnlyThisAppSelectedFallsBackToFullTunnel() {
        val r = rules(SplitTunnelMode.INCLUDE, include = setOf(own))
        assertTrue(r.fellBackToFullTunnel)
        assertTrue(r.allowed.isEmpty())
    }

    @Test
    fun includeOnlyDropsUninstalledAppsButKeepsInstalledOnes() {
        val r = rules(SplitTunnelMode.INCLUDE, include = setOf(gone, mail))
        assertFalse(r.fellBackToFullTunnel)
        assertEquals(listOf(own, mail).sorted(), r.allowed)
    }

    @Test
    fun serviceGuardLeavesBuilderUntouchedWhenNothingIsInstalled() {
        val guard = slice(kotlinSource("VeritasVpnService.kt"), "private fun applyIncludeOnly(", "private fun openLockdownHold(")
        val check = guard.indexOf("if (others.isEmpty())")
        val ret = guard.indexOf("return", check)
        val apply = guard.indexOf("SplitTunnelPolicy.apply(")
        assertTrue(check in 0 until apply)
        assertTrue(ret in check until apply)
        assertTrue(guard.contains("VpnSettings.isPackageInstalled(this, it)"))
        assertTrue(guard.contains("it != own"))
    }

    @Test
    fun uiPromptsWhenIncludeOnlyHasNoApps() {
        val ui = kotlinSource("../ui/TunnelSettingsScreen.kt")
        assertTrue(ui.contains("includeOnly && installedSelectedCount == 0"))
        assertTrue(ui.contains("R.string.split_tunnel_include_empty_prompt"))
    }

    // This app's package

    @Test
    fun ownPackageIsNeverExcludedInExcludeMode() {
        val r = rules(SplitTunnelMode.EXCLUDE, bypass = setOf(mail))
        assertFalse(own in r.disallowed)
    }

    @Test
    fun ownPackageStaysInsideTheTunnelInIncludeOnlyMode() {
        // The egress check binds to the VPN network, which needs this app inside the tun.
        val r = rules(SplitTunnelMode.INCLUDE, include = setOf(mail, bank))
        assertTrue(own in r.allowed)
        assertFalse(own in r.disallowed)
    }

    @Test
    fun ownPackageIsOutsideTheSignedOutHoldInBothModes() {
        val exclude = SplitTunnelPolicy.holdRules(SplitTunnelMode.EXCLUDE, own, setOf(mail), setOf(bank), allInstalled)
        assertTrue(own in exclude.disallowed)
        assertTrue(mail in exclude.disallowed)
        assertTrue(exclude.allowed.isEmpty())

        val include = SplitTunnelPolicy.holdRules(SplitTunnelMode.INCLUDE, own, setOf(mail), setOf(bank), allInstalled)
        assertEquals(listOf(bank), include.allowed)
        assertTrue(include.disallowed.isEmpty())
        assertFalse(own in include.allowed)
    }

    @Test
    fun holdIncludeOnlyWithNothingInstalledKeepsExistingHold() {
        val hold = SplitTunnelPolicy.holdRules(SplitTunnelMode.INCLUDE, own, setOf(mail), setOf(gone), allInstalled)
        assertEquals(listOf(own), hold.disallowed)
        assertTrue(hold.allowed.isEmpty())
    }

    @Test
    fun holdExcludeModeMatchesPreviousBehavior() {
        val hold = SplitTunnelPolicy.holdRules(SplitTunnelMode.EXCLUDE, own, setOf(mail, " " + own), emptySet(), allInstalled)
        assertEquals(LockdownHold.disallowedPackages(own, setOf(mail, " " + own)).sorted(), hold.disallowed)
    }

    // Live reconnect / apply behavior

    @Test
    fun modeChangeWhileConnectedMarksSettingsDirty() {
        assertTrue(
            SplitTunnelPolicy.settingsDirty(
                false, false, setOf(mail), setOf(mail),
                SplitTunnelMode.INCLUDE, SplitTunnelMode.EXCLUDE, emptySet(), emptySet(),
            ),
        )
    }

    @Test
    fun includeListChangeIsDirtyOnlyInIncludeMode() {
        assertTrue(
            SplitTunnelPolicy.settingsDirty(
                false, false, emptySet(), emptySet(),
                SplitTunnelMode.INCLUDE, SplitTunnelMode.INCLUDE, setOf(mail), emptySet(),
            ),
        )
        assertFalse(
            SplitTunnelPolicy.settingsDirty(
                false, false, emptySet(), emptySet(),
                SplitTunnelMode.EXCLUDE, SplitTunnelMode.EXCLUDE, setOf(mail), emptySet(),
            ),
        )
        assertTrue(
            SplitTunnelPolicy.settingsDirty(
                false, false, setOf(mail), emptySet(),
                SplitTunnelMode.EXCLUDE, SplitTunnelMode.EXCLUDE, emptySet(), emptySet(),
            ),
        )
    }

    @Test
    fun unchangedSettingsAreNotDirty() {
        assertFalse(
            SplitTunnelPolicy.settingsDirty(
                true, true, setOf(mail), setOf(mail),
                SplitTunnelMode.INCLUDE, SplitTunnelMode.INCLUDE, setOf(bank), setOf(bank),
            ),
        )
    }

    @Test
    fun activityReconnectBannerAndAppliedSnapshotIncludeMode() {
        val activity = kotlinSource("../MainActivity.kt")
        assertTrue(activity.contains("SplitTunnelPolicy.settingsDirty("))
        assertTrue(activity.contains("appliedSplitMode = splitMode"))
        assertTrue(activity.contains("appliedIncludeApps = includeApps"))
        assertTrue(activity.contains("VpnSettings.setSplitTunnelMode(context, it)"))
        assertTrue(activity.contains("VpnSettings.setIncludeApps(context, it)"))
    }

    @Test
    fun newStringsExistInEnglishAndSpanish() {
        val en = resource("values/strings.xml")
        val es = resource("values-es/strings.xml")
        val names = Regex("""name="(split_tunnel_[a-z_]+)"""").findAll(en).map { it.groupValues[1] }.toSet()
        assertTrue(names.size >= 12)
        for (name in names) assertTrue(name, es.contains("name=\"" + name + "\""))
        assertTrue(en.contains("Block connections without VPN"))
        assertTrue(es.contains("Bloquear conexiones sin VPN"))
    }

    private fun slice(source: String, start: String, end: String): String {
        val from = source.indexOf(start)
        val to = source.indexOf(end, from + start.length)
        assertTrue("$start … $end", from >= 0 && to > from)
        return source.substring(from, to)
    }

    private fun resource(rel: String): String {
        val roots = listOf(File("src/main/res"), File("app/src/main/res"))
        return roots.map { File(it, rel) }.first { it.isFile }.readText()
    }

    private fun kotlinSource(name: String): String {
        val roots = listOf(File("src/main/java/cloud/veritasvpn/vpn"), File("app/src/main/java/cloud/veritasvpn/vpn"))
        return roots.map { File(it, name).normalize() }.first { it.isFile }.readText()
    }
}
