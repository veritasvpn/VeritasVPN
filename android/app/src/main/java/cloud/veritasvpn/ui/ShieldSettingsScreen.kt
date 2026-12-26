package cloud.veritasvpn.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.delay
import cloud.veritasvpn.R
import cloud.veritasvpn.vpn.ShieldControl
import cloud.veritasvpn.vpn.ShieldMode
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.ui.theme.Cyan
import cloud.veritasvpn.ui.theme.CyanHover
import cloud.veritasvpn.ui.theme.Ink
import cloud.veritasvpn.ui.theme.Ink3
import cloud.veritasvpn.ui.theme.LineStrong
import cloud.veritasvpn.ui.theme.Paper
import cloud.veritasvpn.ui.theme.PaperDim
import cloud.veritasvpn.ui.theme.PaperMuted
import cloud.veritasvpn.ui.theme.PremiumBackdrop
import cloud.veritasvpn.ui.theme.PremiumEnter
import cloud.veritasvpn.ui.theme.glassSurface
import cloud.veritasvpn.vpn.ShieldCategoryRow
import cloud.veritasvpn.vpn.ShieldNoticePrefs
import cloud.veritasvpn.vpn.ShieldPolicy

@Composable
fun ShieldSettingsScreen(
    policy: ShieldPolicy,
    noticePrefs: ShieldNoticePrefs,
    rows: List<ShieldCategoryRow>,
    isPremium: Boolean,
    connected: Boolean,
    error: String?,
    shieldMode: ShieldMode = ShieldMode.ON,
    pausedUntilEpochMs: Long = 0L,
    onMasterChange: (Boolean) -> Unit = {},
    onPause: () -> Unit = {},
    onResume: () -> Unit = {},
    onPolicyChange: (ShieldPolicy) -> Unit,
    onNoticePrefsChange: (ShieldNoticePrefs) -> Unit,
    onUpgrade: () -> Unit,
    onBack: () -> Unit,
    authRepository: cloud.veritasvpn.auth.AuthRepository? = null,
) {
    PremiumBackdrop {
    PremiumEnter {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding()
            .verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 16.dp)
    ) {
        PremiumTopBar(eyebrow = "CONNECTION", title = "Veritas Shield", onBack = onBack)

        Spacer(Modifier.height(22.dp))
        Text("ADVANCED VPN PROTECTION", style = MaterialTheme.typography.labelSmall, color = PaperDim)
        Spacer(Modifier.height(8.dp))
        Text(
            "Blocks known domains in DNS while you are connected. Ads or trackers loaded from the site itself can still run.",
            color = PaperMuted,
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            if (!isPremium) {
                "A free account cannot connect, so Shield is not filtering. Premium connects with malicious sites and trackers on. Ads and adult sites stay off until you turn them on."
            } else if (connected) {
                "Changes apply to this connection immediately."
            } else {
                "Saved on this device. Applied the next time you connect."
            },
            color = PaperDim,
            fontSize = 12.sp,
            lineHeight = 16.sp,
        )
        if (!error.isNullOrBlank()) {
            Spacer(Modifier.height(10.dp))
            Text(error, color = CyanHover, fontSize = 12.sp, lineHeight = 16.sp)
        }

        if (isPremium) {
            Spacer(Modifier.height(14.dp))
            ShieldMasterCard(
                mode = shieldMode,
                pausedUntilEpochMs = pausedUntilEpochMs,
                onMasterChange = onMasterChange,
                onPause = onPause,
                onResume = onResume,
            )
            Spacer(Modifier.height(18.dp))
            Text(stringResource(R.string.shield_advanced), style = MaterialTheme.typography.labelSmall, color = PaperDim)
        }

        Spacer(Modifier.height(14.dp))
        ShieldToggleRow(
            title = "Block ads",
            subtitle = "Stop known ad domains from resolving. A page can still show an ad that is not a separate domain.",
            checked = policy.blockAds,
            locked = !isPremium,
            onCheckedChange = { onPolicyChange(policy.copy(blockAds = it)) },
            onUpgrade = onUpgrade,
        )
        Spacer(Modifier.height(8.dp))
        ShieldToggleRow(
            title = "Block malicious sites",
            subtitle = "Malware, phishing, scam, and cryptomining domains.",
            checked = policy.blockMalicious,
            locked = !isPremium,
            onCheckedChange = { onPolicyChange(policy.copy(blockMalicious = it)) },
            onUpgrade = onUpgrade,
        )
        Spacer(Modifier.height(8.dp))
        ShieldToggleRow(
            title = "Block trackers",
            subtitle = "Stop known tracker domains from resolving. A tracker served from the site itself can still run.",
            checked = policy.blockTrackers,
            locked = !isPremium,
            onCheckedChange = { onPolicyChange(policy.copy(blockTrackers = it)) },
            onUpgrade = onUpgrade,
        )
        Spacer(Modifier.height(8.dp))
        ShieldToggleRow(
            title = "Block adult sites",
            subtitle = "Known adult domains. Shield does not scan page content.",
            checked = policy.blockAdult,
            locked = !isPremium,
            onCheckedChange = { onPolicyChange(policy.copy(blockAdult = it)) },
            onUpgrade = onUpgrade,
        )
        if (isPremium) {
            Spacer(Modifier.height(18.dp))
            Text("BLOCKED", style = MaterialTheme.typography.labelSmall, color = PaperDim)
            Spacer(Modifier.height(6.dp))
            Text(
                "Counts are for this account, in UTC. A category that is off is not shown as blocked.",
                color = PaperDim,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )
            Spacer(Modifier.height(8.dp))
            ShieldWeeklyHeadline(rows)
            rows.forEach { row ->
                Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(row.group.label, color = Paper, modifier = Modifier.weight(1f), fontSize = 14.sp)
                    Text(
                        if (row.enabled) "${row.today} today · ${row.week} this week" else "Off",
                        color = if (row.enabled) Paper else PaperDim,
                        fontSize = 13.sp,
                    )
                }
            }
            Spacer(Modifier.height(14.dp))
            Text("NOTICES", style = MaterialTheme.typography.labelSmall, color = PaperDim)
            Spacer(Modifier.height(6.dp))
            Text(
                "A notice names the blocked site. Adult notices do not include the site name. Trackers, ads, and adult notices stay off unless you turn them on.",
                color = PaperDim,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )
            Spacer(Modifier.height(8.dp))
            NoticeSwitch("Malicious sites", noticePrefs.malicious && policy.blockMalicious, policy.blockMalicious) {
                onNoticePrefsChange(noticePrefs.copy(malicious = it))
            }
            NoticeSwitch("Trackers", noticePrefs.trackers && policy.blockTrackers, policy.blockTrackers) {
                onNoticePrefsChange(noticePrefs.copy(trackers = it))
            }
            NoticeSwitch("Ads", noticePrefs.ads && policy.blockAds, policy.blockAds) {
                onNoticePrefsChange(noticePrefs.copy(ads = it))
            }
            NoticeSwitch("Adult sites", noticePrefs.adult && policy.blockAdult, policy.blockAdult) {
                onNoticePrefsChange(noticePrefs.copy(adult = it))
            }
        }
        ShieldCustomRulesSection(isPremium = isPremium, auth = authRepository)
        Spacer(Modifier.height(28.dp))
    }
    }
    }
}

@Composable
private fun ShieldMasterCard(
    mode: ShieldMode,
    pausedUntilEpochMs: Long,
    onMasterChange: (Boolean) -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
) {
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(mode, pausedUntilEpochMs) {
        while (mode == ShieldMode.PAUSED) {
            nowMs = System.currentTimeMillis()
            delay(1_000L)
        }
    }
    val on = mode == ShieldMode.ON
    val border = if (on) CyanHover.copy(alpha = 0.55f) else LineStrong.copy(alpha = 0.85f)
    Column(
        Modifier.fillMaxWidth()
            .glassSurface(RoundedCornerShape(18.dp), borderColor = border)
            .padding(16.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(end = 10.dp)) {
                Text(stringResource(R.string.shield_master_title), color = Paper, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                Spacer(Modifier.height(4.dp))
                Text(
                    stringResource(
                        when (mode) {
                            ShieldMode.ON -> R.string.shield_master_state_on
                            ShieldMode.OFF -> R.string.shield_master_state_off
                            ShieldMode.PAUSED -> R.string.shield_master_state_paused
                        }
                    ),
                    color = if (on) Cyan else PaperDim,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(4.dp))
                Text(stringResource(R.string.shield_master_subtitle), color = PaperMuted, fontSize = 12.sp, lineHeight = 16.sp)
            }
            Switch(
                checked = on,
                onCheckedChange = onMasterChange,
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color.White,
                    checkedTrackColor = Cyan,
                    uncheckedThumbColor = PaperDim,
                    uncheckedTrackColor = Ink3,
                ),
            )
        }
        when (mode) {
            ShieldMode.ON -> {
                Spacer(Modifier.height(12.dp))
                ShieldPillButton(stringResource(R.string.shield_pause_action), filled = false, onClick = onPause)
            }
            ShieldMode.PAUSED -> {
                Spacer(Modifier.height(12.dp))
                val remaining = (pausedUntilEpochMs - nowMs).coerceAtLeast(0L)
                Text(
                    stringResource(R.string.shield_paused_countdown, ShieldControl.formatRemaining(remaining)),
                    color = Paper,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 14.sp,
                )
                Spacer(Modifier.height(8.dp))
                Text(stringResource(R.string.shield_paused_notice), color = CyanHover, fontSize = 12.sp, lineHeight = 16.sp)
                Spacer(Modifier.height(10.dp))
                ShieldPillButton(stringResource(R.string.shield_resume_now), filled = true, onClick = onResume)
            }
            ShieldMode.OFF -> {
                Spacer(Modifier.height(12.dp))
                Text(stringResource(R.string.shield_off_notice), color = CyanHover, fontSize = 12.sp, lineHeight = 16.sp)
            }
        }
    }
}

@Composable
private fun ShieldPillButton(label: String, filled: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Start) {
        Text(
            label,
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(if (filled) Cyan else Ink3)
                .clickable(onClick = onClick)
                .padding(horizontal = 14.dp, vertical = 8.dp),
            color = if (filled) Ink else Paper,
            fontWeight = FontWeight.Bold,
            fontSize = 13.sp,
        )
    }
}

@Composable
private fun NoticeSwitch(
    label: String,
    checked: Boolean,
    enabled: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            if (enabled) "Notify for $label" else "$label notices follow the filter, which is off",
            color = if (enabled) PaperMuted else PaperDim,
            modifier = Modifier.weight(1f).padding(end = 8.dp),
            fontSize = 13.sp,
        )
        Switch(
            checked = checked && enabled,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedTrackColor = Cyan,
                checkedThumbColor = Ink,
            ),
        )
    }
}

@Composable
private fun ShieldToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    locked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    onUpgrade: () -> Unit,
) {
    val border = if (!locked && checked) CyanHover.copy(alpha = 0.55f) else LineStrong.copy(alpha = 0.85f)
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
        if (locked) {
            Text(
                "Upgrade",
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(Cyan)
                    .clickable(onClick = onUpgrade)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                color = Ink,
                fontWeight = FontWeight.Bold,
                fontSize = 12.sp,
            )
        } else {
            Switch(
                checked = checked,
                onCheckedChange = onCheckedChange,
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color.White,
                    checkedTrackColor = Cyan,
                    uncheckedThumbColor = PaperDim,
                    uncheckedTrackColor = Ink3,
                )
            )
        }
    }
}
