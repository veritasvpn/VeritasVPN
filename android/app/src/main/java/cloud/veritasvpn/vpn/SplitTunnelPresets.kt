package cloud.veritasvpn.vpn

/**
 * One-tap split tunnel presets on top of the existing exclude / include-only
 * split tunnel rules. Applying a preset is always an explicit user action and
 * never reconnects the tunnel by itself.
 */
enum class SplitTunnelPreset {
    ALL_THROUGH_VPN,
    ONLY_BROWSER,
    BANKING_OUTSIDE,
}

sealed class SplitTunnelPresetOutcome {
    data class Applied(
        val mode: SplitTunnelMode,
        val bypassApps: Set<String>,
        val includeApps: Set<String>,
        val matchedCount: Int,
    ) : SplitTunnelPresetOutcome()

    data class NoMatchingAppsInstalled(
        val suggestedMode: SplitTunnelMode,
    ) : SplitTunnelPresetOutcome()
}

object SplitTunnelPresets {

    /**
     * Verified Google Play package names for common Android browsers.
     */
    val VERIFIED_BROWSER_PACKAGES: Set<String> = setOf(
        "com.android.chrome",
        "org.mozilla.firefox",
        "com.brave.browser",
        "com.opera.browser",
        "com.microsoft.emmx",
        "com.duckduckgo.mobile.android",
        "com.vivaldi.browser",
        "com.sec.android.app.sbrowser",
    )

    /**
     * Verified Google Play package names for Paraguay banking apps.
     * If none of these are installed on the device, the UI opens the app picker
     * so the user can select their own banking apps.
     */
    val VERIFIED_BANKING_PACKAGES: Set<String> = setOf(
        "py.com.itau.nmb.android",           // Itaú PY
        "py.com.elcomercio.retailbanking",   // ueno bank
        "py.com.bancontinental.contiapp",    // Banco Continental (Contimóvil)
        "py.com.konecta.continental",        // Banco Continental
        "py.com.atlas",                      // Banco Atlas
        "py.com.familiar.app",               // Banco Familiar
        "py.com.sudameris",                  // Sudameris Bank
        "py.com.bancobasa.personas",         // Banco Basa Personas
        "com.gnbsudmov",                     // Banco GNB Paraguay
    )

    fun apply(
        preset: SplitTunnelPreset,
        installedPackages: Set<String>,
        selfPackageName: String,
        currentBypass: Set<String>,
        currentInclude: Set<String>,
    ): SplitTunnelPresetOutcome {
        val candidates = installedPackages.filterTo(mutableSetOf()) { it != selfPackageName }
        return when (preset) {
            SplitTunnelPreset.ALL_THROUGH_VPN -> SplitTunnelPresetOutcome.Applied(
                mode = SplitTunnelMode.EXCLUDE,
                bypassApps = emptySet(),
                includeApps = emptySet(),
                matchedCount = 0,
            )

            SplitTunnelPreset.ONLY_BROWSER -> {
                val matched = candidates.intersect(VERIFIED_BROWSER_PACKAGES)
                if (matched.isEmpty()) {
                    SplitTunnelPresetOutcome.NoMatchingAppsInstalled(SplitTunnelMode.INCLUDE)
                } else {
                    SplitTunnelPresetOutcome.Applied(
                        mode = SplitTunnelMode.INCLUDE,
                        bypassApps = currentBypass,
                        includeApps = matched,
                        matchedCount = matched.size,
                    )
                }
            }

            SplitTunnelPreset.BANKING_OUTSIDE -> {
                val matched = candidates.intersect(VERIFIED_BANKING_PACKAGES)
                if (matched.isEmpty()) {
                    SplitTunnelPresetOutcome.NoMatchingAppsInstalled(SplitTunnelMode.EXCLUDE)
                } else {
                    SplitTunnelPresetOutcome.Applied(
                        mode = SplitTunnelMode.EXCLUDE,
                        bypassApps = matched,
                        includeApps = currentInclude,
                        matchedCount = matched.size,
                    )
                }
            }
        }
    }
}
