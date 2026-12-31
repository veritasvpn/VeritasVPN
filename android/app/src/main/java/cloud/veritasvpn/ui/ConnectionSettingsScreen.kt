package cloud.veritasvpn.ui

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import cloud.veritasvpn.R
import cloud.veritasvpn.ui.theme.*
import cloud.veritasvpn.vpn.KillSwitchStatus
import cloud.veritasvpn.vpn.VeritasVpnService
import cloud.veritasvpn.vpn.VpnKillSwitch
import androidx.core.app.NotificationManagerCompat
import cloud.veritasvpn.vpn.WifiAutoConnect
import cloud.veritasvpn.vpn.WifiReminder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Reads the kill-switch status off the main thread. Never calls VpnService.prepare. */
suspend fun readKillSwitchStatus(context: Context): KillSwitchStatus.Status = withContext(Dispatchers.IO) {
    val service = runCatching { VeritasVpnService.readServiceLockdown() }.getOrNull()
    val sight = runCatching {
        VpnKillSwitch.readSight(context, vpnPrepared = null, allowPrepare = false)
    }.getOrNull()
    KillSwitchStatus.from(service, sight)
}

@Composable
fun ConnectionSettingsScreen(
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    var autoConnect by remember { mutableStateOf(WifiAutoConnect.enabled(context)) }
    var wifiReminder by remember { mutableStateOf(WifiReminder.enabled(context)) }
    var status by remember {
        mutableStateOf<KillSwitchStatus.Status?>(null)
    }
    var openFailed by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) refresh++
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(refresh) {
        status = readKillSwitchStatus(context)
    }

    PremiumBackdrop {
    PremiumEnter {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding()
            .verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 16.dp)
    ) {
        PremiumTopBar(
            eyebrow = stringResource(R.string.connection_settings_title).uppercase(),
            title = stringResource(R.string.connection_settings_title),
            onBack = onBack,
        )

        Spacer(Modifier.height(22.dp))
        ConnectionToggleRow(
            title = stringResource(R.string.wifi_auto_connect_title),
            subtitle = stringResource(R.string.wifi_auto_connect_subtitle),
            checked = autoConnect,
            onCheckedChange = {
                autoConnect = it
                WifiAutoConnect.setEnabled(context, it)
                if (it) {
                    // Settings is open, so the app is in the foreground and may
                    // start the VPN service that hosts the Wi-Fi watch.
                    runCatching {
                        context.startService(
                            android.content.Intent(context, VeritasVpnService::class.java).apply {
                                action = VeritasVpnService.ACTION_ENSURE_LOCKDOWN_HOLD
                            },
                        )
                    }
                }
            },
        )
        Spacer(Modifier.height(8.dp))
        Text(
            stringResource(R.string.wifi_auto_connect_note),
            color = PaperDim, fontSize = 12.sp, lineHeight = 16.sp,
            modifier = Modifier.padding(horizontal = 4.dp),
        )

        Spacer(Modifier.height(16.dp))
        ConnectionToggleRow(
            title = stringResource(R.string.wifi_reminder_title),
            subtitle = stringResource(R.string.wifi_reminder_subtitle),
            checked = wifiReminder,
            onCheckedChange = { enabled ->
                wifiReminder = enabled
                WifiReminder.setEnabled(context, enabled)
                if (enabled) {
                    runCatching {
                        context.startService(
                            android.content.Intent(context, VeritasVpnService::class.java).apply {
                                action = VeritasVpnService.ACTION_ENSURE_LOCKDOWN_HOLD
                            },
                        )
                    }
                }
            },
        )
        val notificationsAllowed = remember(refresh, wifiReminder) {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }
        if (wifiReminder && !notificationsAllowed) {
            Spacer(Modifier.height(8.dp))
            Text(
                stringResource(R.string.wifi_reminder_notifications_off),
                color = WarningOrange, fontSize = 12.sp, lineHeight = 16.sp,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }

        Spacer(Modifier.height(24.dp))
        Text(
            stringResource(R.string.kill_switch_status_title).uppercase(),
            style = MaterialTheme.typography.labelSmall,
            color = PaperDim,
        )
        Spacer(Modifier.height(8.dp))
        Column(
            Modifier.fillMaxWidth()
                .glassSurface(RoundedCornerShape(18.dp))
                .padding(16.dp)
        ) {
            val current = status
            Text(
                stringResource(R.string.kill_switch_status_title),
                color = Paper, fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                stringResource(
                    when (current?.overall) {
                        KillSwitchStatus.Overall.ON -> R.string.kill_switch_status_on
                        KillSwitchStatus.Overall.ALWAYS_ON_ONLY -> R.string.kill_switch_status_always_on_only
                        KillSwitchStatus.Overall.OFF -> R.string.kill_switch_status_off
                        else -> R.string.kill_switch_status_unknown
                    },
                ),
                color = if (current?.overall == KillSwitchStatus.Overall.ON) CyanHover else PaperMuted,
                fontSize = 13.sp, lineHeight = 18.sp,
            )
            if (current != null) {
                Spacer(Modifier.height(10.dp))
                Text(
                    stringResource(R.string.kill_switch_always_on_label, stringResource(switchLabel(current.alwaysOn))),
                    color = PaperMuted, fontSize = 12.sp,
                )
                Text(
                    stringResource(R.string.kill_switch_lockdown_label, stringResource(switchLabel(current.lockdown))),
                    color = PaperMuted, fontSize = 12.sp,
                )
            }
            if (current?.overall != KillSwitchStatus.Overall.ON) {
                Spacer(Modifier.height(10.dp))
                Text(
                    stringResource(R.string.kill_switch_setup_steps),
                    color = PaperDim, fontSize = 12.sp, lineHeight = 16.sp,
                )
            }
            Spacer(Modifier.height(12.dp))
            OutlinedButton(
                onClick = {
                    openFailed = runCatching {
                        context.startActivity(VpnKillSwitch.systemVpnSettingsIntent())
                    }.isFailure
                },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(13.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = CyanHover),
                border = BorderStroke(1.dp, Brush.horizontalGradient(listOf(CyanHover, RoyalHover))),
            ) {
                Text(stringResource(R.string.action_open_vpn_settings))
            }
            if (openFailed) {
                Spacer(Modifier.height(8.dp))
                Text(
                    stringResource(R.string.kill_switch_open_settings_failed),
                    color = PaperMuted, fontSize = 12.sp, lineHeight = 16.sp,
                )
            }
        }
        Spacer(Modifier.height(28.dp))
    }
    }
    }
}

private fun switchLabel(value: KillSwitchStatus.Switch): Int = when (value) {
    KillSwitchStatus.Switch.ON -> R.string.kill_switch_switch_on
    KillSwitchStatus.Switch.OFF -> R.string.kill_switch_switch_off
    KillSwitchStatus.Switch.UNKNOWN -> R.string.kill_switch_switch_unknown
}

@Composable
private fun ConnectionToggleRow(title: String, subtitle: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    val border = if (checked) CyanHover.copy(alpha = 0.55f) else LineStrong.copy(alpha = 0.85f)
    Row(
        Modifier.fillMaxWidth()
            .glassSurface(RoundedCornerShape(18.dp), borderColor = border)
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(end = 10.dp)) {
            Text(title, color = Paper, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Spacer(Modifier.height(4.dp))
            Text(subtitle, color = PaperMuted, fontSize = 12.sp, lineHeight = 16.sp)
        }
        Switch(
            checked = checked, onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = Cyan, uncheckedThumbColor = PaperDim, uncheckedTrackColor = Ink3),
        )
    }
}
