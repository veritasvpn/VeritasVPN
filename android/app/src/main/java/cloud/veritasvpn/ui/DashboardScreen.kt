package cloud.veritasvpn.ui

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import cloud.veritasvpn.R
import cloud.veritasvpn.vpn.UsageMeter
import cloud.veritasvpn.vpn.UsageMeterStore
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cloud.veritasvpn.ui.theme.*
import cloud.veritasvpn.vpn.BlockedNetworkNotice
import cloud.veritasvpn.vpn.ControlPlane
import cloud.veritasvpn.vpn.ShieldCategoryRow

@Composable
fun DashboardScreen(
    connected: Boolean,
    connecting: Boolean,
    onConnect: () -> Unit,
    onDisconnect: () -> Unit,
    onSignIn: () -> Unit,
    onSignOut: () -> Unit,
    onSignOutEverywhere: () -> Unit,
    onPlans: () -> Unit,
    onStealthSettings: () -> Unit,
    onShieldSettings: () -> Unit,
    onTunnelSettings: () -> Unit,
    onConnectionSettings: () -> Unit = {},
    onConnectionHistory: () -> Unit = {},
    onHelp: () -> Unit,
    onOpenKillSwitchSettings: () -> Unit,
    showKillSwitchRequired: Boolean,
    onDismissKillSwitchRequired: () -> Unit,
    isPremium: Boolean,
    billingReady: Boolean,
    statusMsg: String?,
    rxBytes: Long = 0,
    txBytes: Long = 0,
    handshakeMs: Long = 0,
    dnsBlockedCount: Long? = null,
    dnsBlockedBaseline: Long? = null,
    shieldRows: List<ShieldCategoryRow> = emptyList(),
    shieldBanner: String? = null,
    dnsGateway: String? = null,
    transport: String = "",
    reconnecting: Boolean = false,
    handshakeOk: Boolean = false,
    lockdownEnabled: Boolean = false,
    signInAgain: Boolean = false,
    blockedNetwork: BlockedNetworkNotice.Step = BlockedNetworkNotice.Step(),
    onDismissBlockedNetwork: () -> Unit = {},
    onSwitchToStealth: () -> Unit = {},
    onUseMobileData: () -> Unit = {},
    showLockdownPaused: Boolean = false,
    onOpenLockdownVpnSettings: () -> Unit = {},
    lockdownSettingsError: String? = null,
    splitTunnelActive: Boolean = false,
) {
    var showSignOutConfirmation by remember { mutableStateOf(false) }
    var showSignOutEverywhereConfirmation by remember { mutableStateOf(false) }
    var showSettingsMenu by remember { mutableStateOf(false) }
    var showNetworkMap by remember { mutableStateOf(false) }
    val context = LocalContext.current
    var usageResetTick by remember { mutableIntStateOf(0) }
    var showUsageResetConfirm by remember { mutableStateOf(false) }
    val usageSummary = remember(rxBytes, txBytes, connected, usageResetTick) {
        UsageMeterStore.readSummary(context)
    }

    if (showUsageResetConfirm) {
        AlertDialog(
            onDismissRequest = { showUsageResetConfirm = false },
            title = {
                Text(
                    stringResource(R.string.usage_meter_reset_confirm_title),
                    color = Paper,
                    fontWeight = FontWeight.Bold,
                )
            },
            text = {
                Text(
                    stringResource(R.string.usage_meter_reset_confirm_body),
                    color = PaperMuted,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showUsageResetConfirm = false
                        UsageMeterStore.reset(context)
                        usageResetTick++
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = ErrorRed),
                ) {
                    Text(
                        stringResource(R.string.usage_meter_reset_action),
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { showUsageResetConfirm = false }) {
                    Text(stringResource(R.string.lockdown_disconnect_cancel), color = CyanHover)
                }
            },
            containerColor = CardElevated,
            shape = RoundedCornerShape(28.dp),
        )
    }

    if (showKillSwitchRequired) {
        KillSwitchRequiredDialog(
            onOpenSystemVpnSettings = onOpenKillSwitchSettings,
            onCancel = onDismissKillSwitchRequired
        )
    }

    if (showSignOutConfirmation) {
        AlertDialog(
            onDismissRequest = { showSignOutConfirmation = false },
            title = { Text("Sign out from this device?", color = Paper, fontWeight = FontWeight.Bold) },
            text = { Text("Signing out will disconnect your VPN. Continue?", color = PaperMuted) },
            confirmButton = {
                Button(
                    onClick = { showSignOutConfirmation = false; onSignOut() },
                    colors = ButtonDefaults.buttonColors(containerColor = ErrorRed)
                ) { Text("Sign out from this device", color = Ink, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { showSignOutConfirmation = false }) { Text("Cancel", color = CyanHover) } },
            containerColor = CardElevated,
            shape = RoundedCornerShape(28.dp),
        )
    }
    if (showSignOutEverywhereConfirmation) {
        AlertDialog(
            onDismissRequest = { showSignOutEverywhereConfirmation = false },
            title = { Text("Sign out from all devices?", color = Paper, fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    "This revokes all sessions on every device, disconnects VPN on this device, and signs you out locally.",
                    color = PaperMuted
                )
            },
            confirmButton = {
                Button(
                    onClick = { showSignOutEverywhereConfirmation = false; onSignOutEverywhere() },
                    colors = ButtonDefaults.buttonColors(containerColor = ErrorRed)
                ) { Text("Sign out from all devices", color = Color.White, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showSignOutEverywhereConfirmation = false }) {
                    Text("Cancel", color = CyanHover)
                }
            },
            containerColor = CardElevated,
            shape = RoundedCornerShape(28.dp),
        )
    }
    Box(modifier = Modifier.fillMaxSize()) {
    PremiumBackdrop {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 16.dp)
    ) {
        // Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Image(
                painter = painterResource(cloud.veritasvpn.R.drawable.veritas_logo),
                contentDescription = "VeritasVPN shield",
                modifier = Modifier.size(44.dp),
                contentScale = ContentScale.Fit,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                GlassIconButton(onClick = onHelp, contentDescription = "Help and support") {
                    Icon(Icons.AutoMirrored.Rounded.HelpOutline, contentDescription = null, tint = CyanHover, modifier = Modifier.size(21.dp))
                }
                GlassIconButton(onClick = { showSettingsMenu = true }, contentDescription = "Open settings") {
                    Icon(Icons.Rounded.Settings, contentDescription = null, tint = CyanHover, modifier = Modifier.size(21.dp))
                }
            }
        }

        Spacer(Modifier.height(16.dp))

        if (showNetworkMap) {
            NetworkMapView(
                connected = connected,
                connecting = connecting,
                onBack = { showNetworkMap = false }
            )
        } else {
        Spacer(Modifier.height(28.dp))

        val motion = rememberMotionEnabled()
        Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            if (connected || connecting) {
                AnimatedContent(
                    targetState = connected,
                    transitionSpec = {
                        if (motion) {
                            (fadeIn(tween(320)) + slideInVertically { it / 8 }) togetherWith
                                (fadeOut(tween(180)) + slideOutVertically { -it / 10 })
                        } else {
                            EnterTransition.None togetherWith ExitTransition.None
                        }
                    },
                    label = "home-status",
                ) { isConnected ->
                    if (isConnected) {
                        ProtectedStatusCopy(transport = transport)
                    } else {
                        ConnectingStatusCopy(transport = transport)
                    }
                }
                Spacer(Modifier.height(24.dp))
            }

            HeroConnectControl(
                phase = when {
                    connected || reconnecting -> HeroPhaseMapper.decide(
                        connected = connected,
                        connecting = connecting,
                        reconnecting = reconnecting,
                        handshakeOk = handshakeOk,
                    )
                    connecting -> HeroPhase.Connecting
                    !billingReady -> HeroPhase.Checking
                    isPremium -> HeroPhase.Ready
                    else -> HeroPhase.Upsell
                },
                onClick = when (
                    heroMainAction(
                        connecting = connecting,
                        billingReady = billingReady,
                        connected = connected,
                        signInAgain = signInAgain,
                        isPremium = isPremium,
                        reconnecting = reconnecting,
                    )
                ) {
                    HeroMainAction.None -> null
                    HeroMainAction.SignIn -> onSignIn
                    HeroMainAction.Disconnect -> onDisconnect
                    HeroMainAction.Connect -> onConnect
                    HeroMainAction.Plans -> onPlans
                },
                lockdownEnabled = lockdownEnabled,
                signInAgain = signInAgain,
            )

            AnimatedVisibility(
                visible = connected,
                enter = if (motion) fadeIn(tween(360)) + expandVertically(tween(380)) else EnterTransition.None,
                exit = if (motion) fadeOut(tween(180)) + shrinkVertically(tween(200)) else ExitTransition.None,
            ) {
                Column(
                    Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Spacer(Modifier.height(20.dp))
                    LiveTransferStats(
                        rxBytes = rxBytes,
                        txBytes = txBytes,
                        handshakeMs = handshakeMs,
                        dnsBlockedThisSession = if (dnsBlockedCount != null && dnsBlockedBaseline != null) {
                            (dnsBlockedCount - dnsBlockedBaseline).coerceAtLeast(0)
                        } else null,
                        shieldRows = shieldRows.filter { it.enabled },
                        shieldBanner = shieldBanner,
                        dnsGateway = dnsGateway,
                        reconnecting = reconnecting,
                    )
                }
            }

            Spacer(Modifier.height(16.dp))
            DataUsageCard(
                summary = usageSummary,
                splitTunnelActive = splitTunnelActive,
                onResetClick = { showUsageResetConfirm = true },
            )

            if (blockedNetwork.visible) {
                Spacer(Modifier.height(16.dp))
                BlockedNetworkCard(
                    offerStealthSwitch = blockedNetwork.offerStealthSwitch,
                    suggestOtherNetwork = blockedNetwork.suggestOtherNetwork,
                    onSwitchToStealth = onSwitchToStealth,
                    onUseMobileData = onUseMobileData,
                    onDismiss = onDismissBlockedNetwork,
                )
            }

            if (showLockdownPaused) {
                Spacer(Modifier.height(16.dp))
                LockdownPausedCard(
                    onOpenVpnSettings = onOpenLockdownVpnSettings,
                    settingsError = lockdownSettingsError,
                )
            }

            // Status message
            statusMsg?.takeUnless {
                showLockdownPaused && (
                    it == DisconnectUi.LOCKDOWN_NOTE || it == DisconnectUi.CHECK_NOTE
                    )
            }?.takeUnless {
                connecting && (
                    it.startsWith("Connecting", ignoreCase = true) ||
                        it.startsWith("Reconnecting", ignoreCase = true)
                    )
            }?.let { msg ->
                Spacer(Modifier.height(8.dp))
                Text(
                    text = msg,
                    color = when {
                        msg == ControlPlane.SIGN_IN_AGAIN -> WarningOrange
                        connected -> SuccessGreen
                        connecting -> CyanHover
                        else -> WarningOrange
                    },
                    fontSize = 12.sp,
                    textAlign = TextAlign.Center
                )
            }
        }
        }
    }
    }

    SettingsDrawer(
        open = showSettingsMenu,
        onDismiss = { showSettingsMenu = false },
        onPlans = onPlans,
        onNetworkMap = { showNetworkMap = true },
        onStealthSettings = onStealthSettings,
        onShieldSettings = onShieldSettings,
        onTunnelSettings = onTunnelSettings,
        onConnectionSettings = onConnectionSettings,
        onConnectionHistory = onConnectionHistory,
        onHelp = onHelp,
        onSignOut = {
            if (connected || connecting) showSignOutConfirmation = true else onSignOut()
        },
        onSignOutEverywhere = { showSignOutEverywhereConfirmation = true },
    )
    }
}

@Composable
private fun LiveTransferStats(
    rxBytes: Long,
    txBytes: Long,
    handshakeMs: Long,
    dnsBlockedThisSession: Long?,
    shieldRows: List<ShieldCategoryRow>,
    shieldBanner: String?,
    dnsGateway: String?,
    reconnecting: Boolean,
) {
    val countersLive = transferCountersAreLive(reconnecting)
    Column(
        Modifier
            .fillMaxWidth()
            .glassSurface(RoundedCornerShape(20.dp))
            .padding(16.dp)
    ) {
        Text(liveStatsTitle(reconnecting), style = MaterialTheme.typography.labelSmall, color = PaperDim)
        Spacer(Modifier.height(10.dp))
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            StatCell(
                label = "Download",
                value = presentedTransferBytes(rxBytes, reconnecting),
                dimmed = !countersLive,
            )
            StatCell(
                label = "Upload",
                value = presentedTransferBytes(txBytes, reconnecting),
                dimmed = !countersLive,
            )
            StatCell(label = "Handshake", value = formatHandshakeAge(handshakeMs))
        }
        if (dnsBlockedThisSession != null) {
            Spacer(Modifier.height(12.dp))
            HorizontalDivider(color = Line)
            Spacer(Modifier.height(10.dp))
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Shield blocked this session", color = PaperMuted, fontSize = 13.sp)
                Text(
                    dnsBlockedThisSession.toString(),
                    color = Paper,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
        if (!shieldBanner.isNullOrBlank() || shieldRows.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            if (!shieldBanner.isNullOrBlank()) {
                Text(shieldBanner, color = Paper, fontSize = 13.sp, lineHeight = 18.sp)
                Spacer(Modifier.height(6.dp))
            }
            ShieldWeeklyHeadline(shieldRows)
            shieldRows.forEach { row ->
                Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(row.group.label, color = PaperMuted, fontSize = 13.sp)
                    Text(
                        "${row.today} today · ${row.week} this week",
                        color = Paper,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
            Text("Today and this week are UTC, for this account.", color = PaperDim, fontSize = 11.sp)
        }
        Spacer(Modifier.height(12.dp))
        HorizontalDivider(color = Line)
        Spacer(Modifier.height(10.dp))
        Text("Veritas Shield on", color = Paper, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(4.dp))
        Text(
            buildString {
                append(if (!dnsGateway.isNullOrBlank()) "Gateway $dnsGateway" else "Tunnel gateway")
                append(" · malware/phishing blocks via DoH upstreams. Well-known public DoH resolvers are blocked.")
            },
            color = PaperDim,
            fontSize = 12.sp,
            lineHeight = 16.sp
        )
    }
}

@Composable
private fun StatCell(label: String, value: String, dimmed: Boolean = false) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, color = if (dimmed) PaperDim else Paper, fontSize = 14.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(2.dp))
        Text(label, color = PaperDim, fontSize = 11.sp)
    }
}

private fun formatHandshakeAge(handshakeMs: Long): String {
    if (handshakeMs <= 0L) return "—"
    val ageSec = ((System.currentTimeMillis() - handshakeMs) / 1000L).coerceAtLeast(0)
    return when {
        ageSec < 60 -> "${ageSec}s ago"
        ageSec < 3600 -> "${ageSec / 60}m ago"
        else -> "${ageSec / 3600}h ago"
    }
}

@Composable
private fun NetworkMapView(
    connected: Boolean,
    connecting: Boolean,
    onBack: () -> Unit
) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column {
            Text("NETWORK MAP", style = MaterialTheme.typography.labelSmall, color = CyanHover)
            Text("Server location", style = MaterialTheme.typography.headlineMedium, color = Paper)
        }
        TextButton(onClick = onBack) { Text("Back", color = CyanHover, fontWeight = FontWeight.SemiBold) }
    }
    Spacer(Modifier.height(18.dp))
    ConnectionMap(
        connected = connected,
        connecting = connecting,
    )
    Spacer(Modifier.height(10.dp))
    Text("Asunción, Paraguay", color = PaperMuted, fontSize = 13.sp)
    Spacer(Modifier.height(18.dp))
    Row(
        Modifier
            .fillMaxWidth()
            .glassSurface(RoundedCornerShape(20.dp))
            .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column {
                Text("CONNECTION", color = PaperDim, fontSize = 10.sp, letterSpacing = 1.2.sp)
                Text(
                    when { connected -> "Encrypted route active"; connecting -> "Establishing route…"; else -> "No secure route" },
                    color = Paper,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
            Text(
                when { connected -> "SECURED"; connecting -> "CONNECTING"; else -> "OFFLINE" },
                color = when { connected -> SuccessGreen; connecting -> CyanHover; else -> WarningOrange },
                fontSize = 11.sp,
                fontWeight = FontWeight.ExtraBold
            )
    }
}

@Composable
private fun transportLabel(transport: String): String? = when (transport) {
    "udp" -> "Direct UDP"
    "stealth" -> "Stealth"
    "switching" -> "Switching to Stealth…"
    else -> null
}

@Composable
private fun ProtectedStatusCopy(transport: String) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = "CONNECTION SECURED",
            style = MaterialTheme.typography.labelSmall,
            color = Cyan,
        )
        transportLabel(transport)?.let { label ->
            Spacer(Modifier.height(8.dp))
            Text(
                text = label,
                color = if (transport == "switching") WarningOrange else PaperMuted,
                style = MaterialTheme.typography.labelLarge,
                modifier = Modifier
                    .clip(RoundedCornerShape(20.dp))
                    .background((if (transport == "switching") WarningOrange else Cyan).copy(alpha = 0.1f))
                    .border(
                        1.dp,
                        (if (transport == "switching") WarningOrange else Cyan).copy(alpha = 0.28f),
                        RoundedCornerShape(20.dp),
                    )
                    .padding(horizontal = 12.dp, vertical = 5.dp),
            )
        }
    }
}

@Composable
private fun ConnectingStatusCopy(transport: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
        Text(
            when {
                transport == "switching" -> "SWITCHING TO STEALTH"
                transport == "stealth" -> "CONNECTING OVER STEALTH"
                else -> "ESTABLISHING SECURE CONNECTION"
            },
            color = CyanHover,
            style = MaterialTheme.typography.labelSmall,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(10.dp))
        Text(
            when {
                transport == "switching" ->
                    "UDP did not complete a handshake. Switching to Stealth. The VPN stays on."
                transport == "stealth" ->
                    "Connecting over Stealth. WireGuard stays inside the VPN."
                else -> "Creating secure keys and validating encrypted internet access."
            },
            color = PaperMuted,
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
fun KillSwitchRequiredDialog(
    onOpenSystemVpnSettings: () -> Unit,
    onCancel: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text("Kill switch required", color = Paper, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    "Connect stays blocked until Android’s fail-closed VPN settings are on for VeritasVPN. The app cannot turn these on for you:",
                    color = PaperMuted,
                    fontSize = 14.sp,
                    lineHeight = 20.sp
                )
                Text(
                    "1. Always-on VPN",
                    color = Paper,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Text(
                    "2. Block connections without VPN",
                    color = Paper,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Text(
                    "Open system VPN settings and select VeritasVPN. If another VPN app is already listed, Always-on must be VeritasVPN, not that app. Enable both switches, then return here. Connect continues only after both are detected. There is no in-app off switch and no way to connect without them.",
                    color = PaperDim,
                    fontSize = 13.sp,
                    lineHeight = 18.sp
                )
            }
        },
        confirmButton = {
            Button(
                onClick = onOpenSystemVpnSettings,
                colors = ButtonDefaults.buttonColors(containerColor = CyanHover)
            ) {
                Text("Open VPN settings", color = Ink, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onCancel) { Text("Cancel", color = CyanHover) }
        },
        containerColor = CardElevated,
        shape = RoundedCornerShape(28.dp),
    )
}

@Composable
fun ReleaseLockdownDialog(
    onOpenSystemVpnSettings: () -> Unit,
    onDismiss: () -> Unit,
    settingsError: String? = null,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Internet is still blocked", color = Paper, fontWeight = FontWeight.Bold) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    "VeritasVPN is disconnected. Android is still blocking traffic because Always-on VPN and Block connections without VPN stay on. This app cannot turn those switches off.",
                    color = PaperMuted,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
                Text(
                    "1. Open VPN settings and select VeritasVPN",
                    color = Paper,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "2. Turn off Always-on VPN",
                    color = Paper,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "3. Turn off Block connections without VPN",
                    color = Paper,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "While the tunnel is connected, those switches stay required and traffic stays fail-closed. After you disconnect, turn them off to use your normal connection.",
                    color = PaperDim,
                    fontSize = 13.sp,
                    lineHeight = 18.sp,
                )
                settingsError?.let {
                    Text(it, color = WarningOrange, fontSize = 13.sp, lineHeight = 18.sp)
                }
            }
        },
        confirmButton = {
            Button(
                onClick = onOpenSystemVpnSettings,
                colors = ButtonDefaults.buttonColors(containerColor = CyanHover),
            ) {
                Text("Open VPN settings", color = Ink, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Not now", color = CyanHover) }
        },
        containerColor = CardElevated,
        shape = RoundedCornerShape(28.dp),
    )
}

@Composable
private fun DataUsageCard(
    summary: UsageMeter.Summary,
    splitTunnelActive: Boolean,
    onResetClick: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .glassSurface(RoundedCornerShape(18.dp))
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.usage_meter_title),
                style = MaterialTheme.typography.labelSmall,
                color = PaperDim,
            )
            if (summary.today.totalBytes > 0L || summary.month.totalBytes > 0L) {
                TextButton(
                    onClick = onResetClick,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                    modifier = Modifier.height(28.dp),
                ) {
                    Text(
                        stringResource(R.string.usage_meter_reset),
                        color = CyanHover,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            UsagePeriodColumn(
                label = stringResource(R.string.usage_meter_today),
                bucket = summary.today,
                modifier = Modifier.weight(1f),
            )
            UsagePeriodColumn(
                label = stringResource(R.string.usage_meter_month),
                bucket = summary.month,
                modifier = Modifier.weight(1f),
            )
        }
        Spacer(Modifier.height(10.dp))
        Text(
            text = if (splitTunnelActive) {
                stringResource(R.string.usage_meter_note) + " " + stringResource(R.string.usage_meter_split_note)
            } else {
                stringResource(R.string.usage_meter_note)
            },
            color = PaperDim,
            fontSize = 11.sp,
            lineHeight = 15.sp,
        )
    }
}

@Composable
private fun UsagePeriodColumn(
    label: String,
    bucket: UsageMeter.Bucket,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier
            .clip(RoundedCornerShape(12.dp))
            .background(Ink3.copy(alpha = 0.55f))
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(label, color = PaperMuted, fontSize = 11.sp, fontWeight = FontWeight.Medium)
        Spacer(Modifier.height(4.dp))
        Text(
            formatTransferBytes(bucket.totalBytes),
            color = Paper,
            fontSize = 17.sp,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(3.dp))
        Text(
            "↓ ${formatTransferBytes(bucket.rxBytes)} · ↑ ${formatTransferBytes(bucket.txBytes)}",
            color = PaperDim,
            fontSize = 11.sp,
        )
    }
}
