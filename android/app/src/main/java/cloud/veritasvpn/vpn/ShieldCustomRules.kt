package cloud.veritasvpn.vpn

import java.net.IDN
import java.util.Locale

/** One custom Shield rule saved on the account. */
data class ShieldCustomRule(
    val id: String,
    val domain: String,
    val kind: String,
)

enum class ShieldRuleProblem {
    INVALID,
    PROTECTED,
    KIND,
}

sealed class ShieldDomainCheck {
    data class Ok(val domain: String) : ShieldDomainCheck()
    data class Rejected(val problem: ShieldRuleProblem) : ShieldDomainCheck()
}

/**
 * Mirrors wg-manager domain normalization so the app can explain a bad entry
 * before sending it. The server still validates every rule.
 */
object ShieldCustomRules {
    const val MAX_RULES = 100
    const val KIND_ALLOW = "allow"
    const val KIND_BLOCK = "block"

    private val protected = listOf("veritasvpn.cloud", "localhost", "local", "internal", "arpa")
    private val forbidden = " /\\:@?#[]%*,;\"'"

    fun normalizeKind(kind: String): String? = when (kind.trim().lowercase(Locale.ROOT)) {
        KIND_ALLOW -> KIND_ALLOW
        KIND_BLOCK -> KIND_BLOCK
        else -> null
    }

    fun checkDomain(input: String): ShieldDomainCheck {
        if (input.any { it.code < 0x20 || it.code == 0x7f }) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        var d = input.trim().lowercase(Locale.ROOT)
        if (d.startsWith("*.")) d = d.removePrefix("*.")
        d = d.trimEnd('.')
        if (d.isEmpty() || d.length > 253 * 4) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        if (d.any { it in forbidden }) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        val ascii = try {
            IDN.toASCII(d, IDN.USE_STD3_ASCII_RULES).lowercase(Locale.ROOT)
        } catch (_: IllegalArgumentException) {
            return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        }
        if (ascii.length > 253 || !ascii.contains('.')) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        if (isIpLiteral(ascii)) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        val labels = ascii.split('.')
        if (labels.any { !validLabel(it) }) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        if (labels.last().all { it.isDigit() }) return ShieldDomainCheck.Rejected(ShieldRuleProblem.INVALID)
        if (protected.any { ascii == it || ascii.endsWith(".$it") }) {
            return ShieldDomainCheck.Rejected(ShieldRuleProblem.PROTECTED)
        }
        return ShieldDomainCheck.Ok(ascii)
    }

    /** Plain label for a stored rule kind. Unknown kinds read as Block. */
    fun kindLabel(kind: String, allowLabel: String, blockLabel: String): String =
        if (normalizeKind(kind) == KIND_ALLOW) allowLabel else blockLabel

    fun countLabel(count: Int, limit: Int = MAX_RULES): String = "$count / $limit"

    private fun validLabel(label: String): Boolean {
        if (label.isEmpty() || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false
        return label.all { it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '_' }
    }

    private fun isIpLiteral(value: String): Boolean {
        val parts = value.split('.')
        return parts.size == 4 && parts.all { p -> p.isNotEmpty() && p.all { it.isDigit() } && p.toInt() <= 255 }
    }
}
