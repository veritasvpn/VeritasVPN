package cloud.veritasvpn.vpn

/**
 * Per-app split tunnel rules: exclude mode (default, existing "per-app bypass")
 * and include-only mode (only selected apps use the VPN).
 *
 * Pure decision logic with no Android imports, so unit tests cover it directly.
 * The two app lists are mutually exclusive: Android's VpnService.Builder throws
 * if addAllowedApplication and addDisallowedApplication are mixed on one builder,
 * and wireguard-android rejects a config with both Included/ExcludedApplications.
 */
enum class SplitTunnelMode(private val stored: String) {
    /** All apps use the VPN except the selected ones. Default for existing users. */
    EXCLUDE("exclude"),

    /** Only the selected apps use the VPN. */
    INCLUDE("include");

    fun stored(): String = stored

    companion object {
        /** Unknown, blank or missing values mean exclude mode (backward compatible). */
        fun fromStored(raw: String?): SplitTunnelMode =
            if (raw?.trim()?.lowercase() == INCLUDE.stored) INCLUDE else EXCLUDE
    }
}

/** What to put on one VpnService.Builder. At most one list is non-empty. */
data class SplitTunnelRules(
    val allowed: List<String> = emptyList(),
    val disallowed: List<String> = emptyList(),
    /** Include-only was requested but no selected app is installed: normal full tunnel instead. */
    val fellBackToFullTunnel: Boolean = false,
) {
    init {
        require(allowed.isEmpty() || disallowed.isEmpty()) {
            "allowed and disallowed applications are mutually exclusive"
        }
    }

    val usesAllowedList: Boolean get() = allowed.isNotEmpty()
}

/** Signed-out lockdown hold tun rules. At most one list is non-empty. */
data class HoldRules(
    val allowed: List<String> = emptyList(),
    val disallowed: List<String> = emptyList(),
) {
    init {
        require(allowed.isEmpty() || disallowed.isEmpty()) {
            "allowed and disallowed applications are mutually exclusive"
        }
    }
}

object SplitTunnelPolicy {
    private fun clean(packages: Collection<String>): List<String> =
        packages.map { it.trim() }.filter { it.isNotEmpty() }.distinct().sorted()

    /**
     * Apps for IncludedApplications in include-only mode: selected apps that are
     * still installed, never this app itself, plus this app itself so its egress
     * check can bind to the VPN network (the same reason the normal tunnel keeps
     * this package inside the tun). Empty when no selected app is installed.
     */
    fun effectiveIncluded(
        includeApps: Collection<String>,
        ownPackage: String,
        isInstalled: (String) -> Boolean,
    ): List<String> {
        val own = ownPackage.trim()
        val selected = clean(includeApps).filter { it != own }.filter { pkg ->
            runCatching { isInstalled(pkg) }.getOrDefault(false)
        }
        if (selected.isEmpty()) return emptyList()
        return if (own.isEmpty()) selected else (selected + own).sorted()
    }

    /**
     * Rules for the real WireGuard tun.
     *
     * Exclude mode is unchanged from before include-only existed: the saved
     * bypass list, and this package stays inside the tun.
     */
    fun tunnelRules(
        mode: SplitTunnelMode,
        bypassApps: Collection<String>,
        includeApps: Collection<String>,
        ownPackage: String,
        isInstalled: (String) -> Boolean,
    ): SplitTunnelRules = when (mode) {
        SplitTunnelMode.EXCLUDE -> SplitTunnelRules(
                disallowed = bypassApps.map { it.trim() }.filter { it.isNotEmpty() }.distinct(),
            )
        SplitTunnelMode.INCLUDE -> {
            val included = effectiveIncluded(includeApps, ownPackage, isInstalled)
            if (included.isEmpty()) {
                // Never call addAllowedApplication zero times with the intent of
                // "only these apps": an empty allow list would be a full tunnel
                // anyway, and listing only this app would push every other app
                // outside the VPN. Use the normal full tunnel.
                SplitTunnelRules(fellBackToFullTunnel = true)
            } else {
                SplitTunnelRules(allowed = included)
            }
        }
    }

    /**
     * Rules for the signed-out lockdown hold tun.
     *
     * Exclude mode keeps the existing behavior: this app and bypass apps stay
     * outside the discard tun. Include-only with installed selected apps lets
     * only those apps into the discard tun; this app and every other app stay
     * outside, as they do in the real tunnel. Include-only with nothing
     * installed falls back to the exclude-mode hold with no bypass apps.
     */
    fun holdRules(
        mode: SplitTunnelMode,
        ownPackage: String,
        bypassApps: Collection<String>,
        includeApps: Collection<String>,
        isInstalled: (String) -> Boolean,
    ): HoldRules {
        val own = ownPackage.trim()
        if (mode == SplitTunnelMode.INCLUDE) {
            val included = effectiveIncluded(includeApps, own, isInstalled).filter { it != own }
            if (included.isNotEmpty()) return HoldRules(allowed = included)
            return HoldRules(disallowed = LockdownHold.disallowedPackages(own, emptySet()).sorted())
        }
        return HoldRules(disallowed = LockdownHold.disallowedPackages(own, bypassApps.toSet()).sorted())
    }

    /** The [Interface] app line for the WireGuard config, or null for none. Never both. */
    fun configLine(rules: SplitTunnelRules): String? = when {
        rules.allowed.isNotEmpty() -> "IncludedApplications = " + rules.allowed.joinToString(", ")
        rules.disallowed.isNotEmpty() -> "ExcludedApplications = " + rules.disallowed.joinToString(", ")
        else -> null
    };

    /**
     * Apply [rules] to a builder through [allow] / [disallow]. Calls only one
     * of them. A package that is gone (NameNotFoundException) is skipped.
     * Returns the packages that were applied.
     */
    fun apply(
        rules: SplitTunnelRules,
        allow: (String) -> Unit,
        disallow: (String) -> Unit,
    ): List<String> {
        val applied = mutableListOf<String>()
        if (rules.allowed.isNotEmpty()) {
            for (app in rules.allowed) {
                if (runCatching { allow(app) }.isSuccess) applied += app
            }
        } else {
            for (app in rules.disallowed) {
                if (runCatching { disallow(app) }.isSuccess) applied += app
            }
        }
        return applied
    }

    /** True when the split tunnel settings differ from what the live tunnel uses. */
    fun settingsDirty(
        excludeLan: Boolean,
        appliedExcludeLan: Boolean,
        bypassApps: Set<String>,
        appliedBypassApps: Set<String>,
        mode: SplitTunnelMode,
        appliedMode: SplitTunnelMode,
        includeApps: Set<String>,
        appliedIncludeApps: Set<String>,
    ): Boolean {
        if (excludeLan != appliedExcludeLan) return true
        if (mode != appliedMode) return true
        return when (mode) {
            SplitTunnelMode.EXCLUDE -> bypassApps != appliedBypassApps
            SplitTunnelMode.INCLUDE -> includeApps != appliedIncludeApps
        }
    }
}
