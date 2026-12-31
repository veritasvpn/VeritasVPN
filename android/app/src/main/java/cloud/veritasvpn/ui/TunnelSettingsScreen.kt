package cloud.veritasvpn.ui

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import cloud.veritasvpn.R
import cloud.veritasvpn.vpn.SplitTunnelMode
import cloud.veritasvpn.vpn.SplitTunnelPreset
import cloud.veritasvpn.vpn.SplitTunnelPresetOutcome
import cloud.veritasvpn.vpn.SplitTunnelPresets
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.ui.theme.*

private data class LaunchableApp(val label: String, val packageName: String)

@Composable
fun TunnelSettingsScreen(
    excludeLan: Boolean,
    bypassApps: Set<String>,
    showReconnectBanner: Boolean,
    onExcludeLanChange: (Boolean) -> Unit,
    onBypassAppsChange: (Set<String>) -> Unit,
    onBack: () -> Unit,
    splitMode: SplitTunnelMode = SplitTunnelMode.EXCLUDE,
    includeApps: Set<String> = emptySet(),
    onSplitModeChange: (SplitTunnelMode) -> Unit = {},
    onIncludeAppsChange: (Set<String>) -> Unit = {},
    lockdownActive: Boolean = false,
) {
    val context = LocalContext.current
    val installedApps = remember(context) { launchableApps(context) }
    val installedPackageSet = remember(installedApps) { installedApps.mapTo(mutableSetOf()) { it.packageName } }
    var showAppPicker by remember { mutableStateOf(false) }
    var presetNotice by remember { mutableStateOf<String?>(null) }
    val includeOnly = splitMode == SplitTunnelMode.INCLUDE
    val activeApps = if (includeOnly) includeApps else bypassApps
    val onActiveAppsChange: (Set<String>) -> Unit = if (includeOnly) onIncludeAppsChange else onBypassAppsChange
    val selectedApps = installedApps.filter { it.packageName in activeApps }
    val missingApps = activeApps - installedApps.mapTo(mutableSetOf()) { it.packageName }
    // Selected apps that are still installed. Uninstalled ones don't count.
    val installedSelectedCount = activeApps.count { pkg ->
        pkg != context.packageName && runCatching {
            context.packageManager.getPackageInfo(pkg, 0)
            true
        }.getOrDefault(false)
    }

    if (showAppPicker) {
        AppBypassPicker(
            apps = installedApps,
            selectedPackages = activeApps,
            includeOnly = includeOnly,
            onDismiss = { showAppPicker = false },
            onApply = {
                onActiveAppsChange(it)
                showAppPicker = false
            }
        )
    }

    PremiumBackdrop {
    PremiumEnter {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding()
            .verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 16.dp)
    ) {
        PremiumTopBar(eyebrow = "CONNECTION", title = "Split tunnel", onBack = onBack)

        if (showReconnectBanner) {
            Spacer(Modifier.height(16.dp))
            SettingsReconnectBanner()
        }

        Spacer(Modifier.height(22.dp))
        Text("ROUTING", style = MaterialTheme.typography.labelSmall, color = PaperDim)
        Spacer(Modifier.height(8.dp))
        Column(
            Modifier.fillMaxWidth()
                .glassSurface(RoundedCornerShape(20.dp), borderColor = CyanHover.copy(alpha = 0.45f))
                .padding(16.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(10.dp).background(Cyan, CircleShape))
                Spacer(Modifier.width(8.dp))
                Text("Protected connection", color = CyanHover, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(10.dp))
            Text("Route your internet through VeritasVPN", color = Paper, fontSize = 17.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(5.dp))
            Text(
                "Your browser, apps, and DNS use the encrypted WireGuard tunnel unless you choose a local-network or per-app exception below.",
                color = PaperMuted, fontSize = 13.sp, lineHeight = 18.sp
            )
        }

        Spacer(Modifier.height(10.dp))
        SettingToggleRow(
            title = "Allow local network access",
            subtitle = "Keep devices on your home, office, or hotel network reachable. Internet traffic still uses VeritasVPN.",
            checked = excludeLan,
            onCheckedChange = onExcludeLanChange
        )
        Text(
            stringResource(R.string.lan_ipv6_note),
            color = PaperDim,
            fontSize = 12.sp,
            lineHeight = 16.sp,
            modifier = Modifier.padding(top = 6.dp, start = 4.dp, end = 4.dp),
        )
        if (lockdownActive) {
            // Android's lockdown blocks every connection outside the VPN,
            // including local-network routes excluded from the tunnel.
            Spacer(Modifier.height(10.dp))
            SplitNotice(stringResource(R.string.split_tunnel_lan_lockdown_notice), warning = true)
        }

        Spacer(Modifier.height(24.dp))
        Text(stringResource(R.string.split_tunnel_presets_label), style = MaterialTheme.typography.labelSmall, color = PaperDim)
        Spacer(Modifier.height(8.dp))
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SplitPresetButton(
                title = stringResource(R.string.split_tunnel_preset_all_title),
                subtitle = stringResource(R.string.split_tunnel_preset_all_subtitle),
                onClick = {
                    val outcome = SplitTunnelPresets.apply(
                        preset = SplitTunnelPreset.ALL_THROUGH_VPN,
                        installedPackages = installedPackageSet,
                        selfPackageName = context.packageName,
                        currentBypass = bypassApps,
                        currentInclude = includeApps,
                    )
                    if (outcome is SplitTunnelPresetOutcome.Applied) {
                        onSplitModeChange(outcome.mode)
                        onBypassAppsChange(outcome.bypassApps)
                        onIncludeAppsChange(outcome.includeApps)
                        presetNotice = context.getString(R.string.split_tunnel_preset_all_applied)
                    }
                },
            )
            SplitPresetButton(
                title = stringResource(R.string.split_tunnel_preset_browser_title),
                subtitle = stringResource(R.string.split_tunnel_preset_browser_subtitle),
                onClick = {
                    when (
                        val outcome = SplitTunnelPresets.apply(
                            preset = SplitTunnelPreset.ONLY_BROWSER,
                            installedPackages = installedPackageSet,
                            selfPackageName = context.packageName,
                            currentBypass = bypassApps,
                            currentInclude = includeApps,
                        )
                    ) {
                        is SplitTunnelPresetOutcome.Applied -> {
                            onSplitModeChange(outcome.mode)
                            onIncludeAppsChange(outcome.includeApps)
                            presetNotice = context.getString(
                                R.string.split_tunnel_preset_applied_count,
                                outcome.matchedCount,
                            )
                        }
                        is SplitTunnelPresetOutcome.NoMatchingAppsInstalled -> {
                            onSplitModeChange(outcome.suggestedMode)
                            presetNotice = context.getString(R.string.split_tunnel_preset_none_found)
                            showAppPicker = true
                        }
                    }
                },
            )
            SplitPresetButton(
                title = stringResource(R.string.split_tunnel_preset_banking_title),
                subtitle = stringResource(R.string.split_tunnel_preset_banking_subtitle),
                onClick = {
                    when (
                        val outcome = SplitTunnelPresets.apply(
                            preset = SplitTunnelPreset.BANKING_OUTSIDE,
                            installedPackages = installedPackageSet,
                            selfPackageName = context.packageName,
                            currentBypass = bypassApps,
                            currentInclude = includeApps,
                        )
                    ) {
                        is SplitTunnelPresetOutcome.Applied -> {
                            onSplitModeChange(outcome.mode)
                            onBypassAppsChange(outcome.bypassApps)
                            presetNotice = context.getString(
                                R.string.split_tunnel_preset_applied_count,
                                outcome.matchedCount,
                            )
                        }
                        is SplitTunnelPresetOutcome.NoMatchingAppsInstalled -> {
                            onSplitModeChange(outcome.suggestedMode)
                            presetNotice = context.getString(R.string.split_tunnel_preset_none_found)
                            showAppPicker = true
                        }
                    }
                },
            )
        }
        presetNotice?.let { notice ->
            Spacer(Modifier.height(10.dp))
            SplitNotice(notice, warning = false)
        }

        Spacer(Modifier.height(24.dp))
        Text(stringResource(R.string.split_tunnel_mode_label), style = MaterialTheme.typography.labelSmall, color = PaperDim)
        Spacer(Modifier.height(8.dp))
        SplitModeOption(
            title = stringResource(R.string.split_tunnel_mode_exclude_title),
            subtitle = stringResource(R.string.split_tunnel_mode_exclude_subtitle),
            selected = !includeOnly,
            onClick = { onSplitModeChange(SplitTunnelMode.EXCLUDE) },
        )
        Spacer(Modifier.height(8.dp))
        SplitModeOption(
            title = stringResource(R.string.split_tunnel_mode_include_title),
            subtitle = stringResource(R.string.split_tunnel_mode_include_subtitle),
            selected = includeOnly,
            onClick = { onSplitModeChange(SplitTunnelMode.INCLUDE) },
        )

        Spacer(Modifier.height(24.dp))
        Text(
            if (includeOnly) stringResource(R.string.split_tunnel_include_section) else "PER-APP BYPASS",
            style = MaterialTheme.typography.labelSmall,
            color = PaperDim,
        )
        Spacer(Modifier.height(7.dp))
        Text(
            if (includeOnly) {
                stringResource(R.string.split_tunnel_include_description)
            } else {
                "Choose apps that should use your regular internet connection instead of the VPN. Those apps expose your normal network IP address."
            },
            color = PaperMuted, fontSize = 13.sp, lineHeight = 18.sp
        )
        if (includeOnly && installedSelectedCount == 0) {
            Spacer(Modifier.height(10.dp))
            SplitNotice(stringResource(R.string.split_tunnel_include_empty_prompt), warning = true)
        }
        Spacer(Modifier.height(10.dp))
        OutlinedButton(
            onClick = { showAppPicker = true }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(13.dp),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = CyanHover),
            border = BorderStroke(1.dp, Brush.horizontalGradient(listOf(CyanHover, RoyalHover)))
        ) {
            Text(if (activeApps.isEmpty()) "Choose apps" else "Manage ${activeApps.size} selected app${if (activeApps.size == 1) "" else "s"}")
        }

        if (activeApps.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Column(
                Modifier.fillMaxWidth().glassSurface(RoundedCornerShape(18.dp))
            ) {
                selectedApps.forEachIndexed { index, app ->
                    BypassAppRow(
                        app.label,
                        if (includeOnly) stringResource(R.string.split_tunnel_include_row_detail) else "Uses your regular connection",
                    ) { onActiveAppsChange(activeApps - app.packageName) }
                    if (index != selectedApps.lastIndex || missingApps.isNotEmpty()) HorizontalDivider(color = LineStrong)
                }
                missingApps.sorted().forEachIndexed { index, packageName ->
                    BypassAppRow("Unavailable app", packageName) { onActiveAppsChange(activeApps - packageName) }
                    if (index != missingApps.sorted().lastIndex) HorizontalDivider(color = LineStrong)
                }
            }
        }
        Spacer(Modifier.height(20.dp))
        SplitNotice(stringResource(R.string.split_tunnel_lockdown_notice), warning = false)
        Spacer(Modifier.height(28.dp))
    }
    }
    }
}

@Composable
private fun SplitModeOption(title: String, subtitle: String, selected: Boolean, onClick: () -> Unit) {
    val border = if (selected) CyanHover.copy(alpha = 0.55f) else LineStrong.copy(alpha = 0.85f)
    Row(
        Modifier.fillMaxWidth()
            .glassSurface(RoundedCornerShape(18.dp), borderColor = border)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(
            selected = selected,
            onClick = onClick,
            colors = RadioButtonDefaults.colors(selectedColor = Cyan, unselectedColor = PaperDim),
        )
        Spacer(Modifier.width(6.dp))
        Column(Modifier.weight(1f)) {
            Text(title, color = Paper, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Spacer(Modifier.height(3.dp))
            Text(subtitle, color = PaperMuted, fontSize = 12.sp, lineHeight = 16.sp)
        }
    }
}

@Composable
private fun SplitNotice(text: String, warning: Boolean) {
    val accent = if (warning) WarningOrange else PaperMuted
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .border(1.dp, accent.copy(alpha = 0.42f), RoundedCornerShape(16.dp))
            .background(accent.copy(alpha = 0.08f))
            .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
        Text(text, color = if (warning) WarningOrange else PaperMuted, fontSize = 13.sp, lineHeight = 18.sp)
    }
}

@Composable
private fun BypassAppRow(label: String, detail: String, onRemove: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(34.dp).background(Cyan.copy(alpha = 0.13f), CircleShape), contentAlignment = Alignment.Center) {
            Text(label.take(1).uppercase(), color = CyanHover, fontWeight = FontWeight.Bold, fontSize = 14.sp)
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(label, color = Paper, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(detail, color = PaperDim, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        TextButton(onClick = onRemove) { Text("Remove", fontSize = 12.sp) }
    }
}

@Composable
private fun AppBypassPicker(
    apps: List<LaunchableApp>,
    selectedPackages: Set<String>,
    onDismiss: () -> Unit,
    onApply: (Set<String>) -> Unit,
    includeOnly: Boolean = false,
) {
    var query by remember { mutableStateOf("") }
    var selected by remember(selectedPackages) { mutableStateOf(selectedPackages) }
    val visibleApps = remember(apps, query) {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) apps else apps.filter { it.label.lowercase().contains(needle) || it.packageName.lowercase().contains(needle) }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = CardElevated,
        shape = RoundedCornerShape(28.dp),
        titleContentColor = Paper,
        textContentColor = PaperMuted,
        title = { Text(if (includeOnly) stringResource(R.string.split_tunnel_include_picker_title) else "Choose apps to bypass") },
        text = {
            Column {
                Text(
                    if (includeOnly) {
                        stringResource(R.string.split_tunnel_include_picker_description)
                    } else {
                        "Selected apps will use your regular connection instead of VeritasVPN."
                    },
                    fontSize = 13.sp,
                    lineHeight = 18.sp,
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = query, onValueChange = { query = it }, modifier = Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text("Search installed apps") },
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Paper, unfocusedTextColor = Paper, focusedBorderColor = CyanHover,
                        unfocusedBorderColor = LineStrong, cursorColor = CyanHover,
                        focusedContainerColor = CardElevated, unfocusedContainerColor = CardElevated
                    )
                )
                Spacer(Modifier.height(8.dp))
                Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
                    if (visibleApps.isEmpty()) Text("No matching apps found", color = PaperDim, modifier = Modifier.padding(vertical = 18.dp))
                    visibleApps.forEach { app ->
                        Row(
                            Modifier.fillMaxWidth().clickable {
                                selected = if (app.packageName in selected) selected - app.packageName else selected + app.packageName
                            }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically
                        ) {
                            Checkbox(
                                checked = app.packageName in selected,
                                onCheckedChange = { checked -> selected = if (checked) selected + app.packageName else selected - app.packageName },
                                colors = CheckboxDefaults.colors(checkedColor = Cyan, checkmarkColor = Ink)
                            )
                            Spacer(Modifier.width(8.dp))
                            Column {
                                Text(app.label, color = Paper, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(app.packageName, color = PaperDim, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { onApply(selected) }) { Text("Apply") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = PaperMuted) } }
    )
}

private fun launchableApps(context: Context): List<LaunchableApp> {
    val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    return context.packageManager.queryIntentActivities(intent, PackageManager.MATCH_ALL)
        .mapNotNull { resolveInfo ->
            val packageName = resolveInfo.activityInfo?.packageName ?: return@mapNotNull null
            if (packageName == context.packageName) return@mapNotNull null
            LaunchableApp(resolveInfo.loadLabel(context.packageManager).toString(), packageName)
        }
        .distinctBy { it.packageName }
        .sortedBy { it.label.lowercase() }
}

@Composable
private fun SettingToggleRow(title: String, subtitle: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    val border = if (checked) CyanHover.copy(alpha = 0.55f) else LineStrong.copy(alpha = 0.85f)
    Row(
        Modifier.fillMaxWidth()
            .glassSurface(RoundedCornerShape(18.dp), borderColor = border)
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f).padding(end = 10.dp)) {
            Text(title, color = Paper, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Spacer(Modifier.height(4.dp))
            Text(subtitle, color = PaperMuted, fontSize = 12.sp, lineHeight = 16.sp)
        }
        Switch(
            checked = checked, onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = Cyan, uncheckedThumbColor = PaperDim, uncheckedTrackColor = Ink3)
        )
    }
}

@Composable
private fun SplitPresetButton(
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .glassSurface(RoundedCornerShape(16.dp), borderColor = LineStrong.copy(alpha = 0.85f))
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
    ) {
        Text(title, color = CyanHover, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
        Spacer(Modifier.height(3.dp))
        Text(subtitle, color = PaperMuted, fontSize = 12.sp, lineHeight = 16.sp)
    }
}
