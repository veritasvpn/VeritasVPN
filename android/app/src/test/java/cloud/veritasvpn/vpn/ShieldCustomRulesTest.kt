package cloud.veritasvpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ShieldCustomRulesTest {
    @Test
    fun normalizesCaseTrailingDotAndLeadingWildcard() {
        assertEquals(ShieldDomainCheck.Ok("example.com"), ShieldCustomRules.checkDomain(" Example.COM. "))
        assertEquals(ShieldDomainCheck.Ok("ads.example.com"), ShieldCustomRules.checkDomain("*.ads.example.com"))
        assertEquals(ShieldDomainCheck.Ok("xn--bcher-kva.example"), ShieldCustomRules.checkDomain("bücher.example"))
    }

    @Test
    fun rejectsInvalidHostnamesAndAddresses() {
        for (bad in listOf("", "com", "exa mple.com", "https://example.com", "example.com/path", "1.2.3.4", "-bad.example", "example.123", "a..example.com")) {
            assertTrue(bad, ShieldCustomRules.checkDomain(bad) is ShieldDomainCheck.Rejected)
        }
        assertEquals(ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID), ShieldCustomRules.checkDomain("bad\n.example"))
    }

    @Test
    fun rejectsProtectedDomains() {
        assertEquals(ShieldDomainCheck.Rejected(ShieldRuleProblem.PROTECTED), ShieldCustomRules.checkDomain("veritasvpn.cloud"))
        assertEquals(ShieldDomainCheck.Rejected(ShieldRuleProblem.PROTECTED), ShieldCustomRules.checkDomain("API.veritasvpn.cloud."))
        assertEquals(ShieldDomainCheck.Ok("notveritasvpn.cloud"), ShieldCustomRules.checkDomain("notveritasvpn.cloud"))
    }

    @Test
    fun formatsKindAndCount() {
        assertEquals("Allow", ShieldCustomRules.kindLabel("ALLOW", "Allow", "Block"))
        assertEquals("Block", ShieldCustomRules.kindLabel("block", "Allow", "Block"))
        assertEquals("Block", ShieldCustomRules.kindLabel("other", "Allow", "Block"))
        assertEquals("Permitir", ShieldCustomRules.kindLabel("allow", "Permitir", "Bloquear"))
        assertEquals("3 / 100", ShieldCustomRules.countLabel(3))
        assertEquals("allow", ShieldCustomRules.normalizeKind(" Allow "))
    }
}
