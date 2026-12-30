package cloud.veritasvpn

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import cloud.veritasvpn.api.ApiClient
import cloud.veritasvpn.api.BillingStatus
import cloud.veritasvpn.api.PurchaseHistoryItem
import cloud.veritasvpn.api.PeerListResponse
import cloud.veritasvpn.api.PeerResponse
import cloud.veritasvpn.auth.AuthRepository
import cloud.veritasvpn.auth.AuthenticatedApi
import cloud.veritasvpn.auth.ControlAccess
import cloud.veritasvpn.auth.ControlRefresh
import cloud.veritasvpn.auth.SessionExpiredException
import cloud.veritasvpn.BuildConfig
import cloud.veritasvpn.billing.AccountBillingRefresh
import cloud.veritasvpn.billing.BillingRepository
import cloud.veritasvpn.billing.PlanEntitlement
import cloud.veritasvpn.billing.PlayPlanPrice
import cloud.veritasvpn.billing.StoreBillingCallbacks
import cloud.veritasvpn.billing.createStoreBilling
import java.io.IOException
import cloud.veritasvpn.support.ConnectTiming
import cloud.veritasvpn.support.DiagnosticLog
import cloud.veritasvpn.support.SupportLinks
import cloud.veritasvpn.support.isRecordableError
import cloud.veritasvpn.support.sanitizeError
import cloud.veritasvpn.ui.ConnectionHistoryScreen
import cloud.veritasvpn.ui.ConnectionSettingsScreen
import cloud.veritasvpn.ui.AuthScreen
import cloud.veritasvpn.ui.CircleDisconnect
import cloud.veritasvpn.ui.SignInAgainSignal
import cloud.veritasvpn.vpn.BlockedNetworkNotice
import cloud.veritasvpn.vpn.ControlPlane
import cloud.veritasvpn.vpn.MobileDataSettings
import cloud.veritasvpn.vpn.SplitTunnelPolicy
import cloud.veritasvpn.vpn.StealthApply
import cloud.veritasvpn.vpn.StealthDial
import cloud.veritasvpn.vpn.StealthMode
import cloud.veritasvpn.vpn.ValidatedNetworks
import cloud.veritasvpn.vpn.ProvisionRoute
import cloud.veritasvpn.vpn.EndpointRefresh
import cloud.veritasvpn.vpn.PeerCheckLog
import cloud.veritasvpn.vpn.ReprovisionFlight
import cloud.veritasvpn.ui.VpnDisclosureScreen
import cloud.veritasvpn.ui.DashboardScreen
import cloud.veritasvpn.ui.DisconnectUi
import cloud.veritasvpn.ui.DiagnosticsScreen
import cloud.veritasvpn.ui.HelpScreen
import cloud.veritasvpn.ui.ReleaseLockdownDialog
import cloud.veritasvpn.ui.AccountScreen
import cloud.veritasvpn.ui.ExternalCheckout
import cloud.veritasvpn.ui.ShieldSettingsScreen
import cloud.veritasvpn.ui.StealthSettingsScreen
import cloud.veritasvpn.ui.TunnelSettingsScreen
import cloud.veritasvpn.ui.OnboardingGate
import cloud.veritasvpn.ui.theme.VeritasVPNTheme
import cloud.veritasvpn.vpn.ReconnectDecisions
import cloud.veritasvpn.vpn.VeritasVpnService
import cloud.veritasvpn.vpn.VpnKillSwitch
import cloud.veritasvpn.vpn.VpnSettings
import cloud.veritasvpn.vpn.WireGuardSession
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.wireguard.crypto.KeyPair
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import cloud.veritasvpn.secure.SecurePrefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

private const val BILLING_CACHE_PREFS = "veritas_billing_cache"

private fun billingCacheKey(accountId: String, field: String): String =
    "billing_" + accountId + "_" + field

private fun readCachedBillingStatus(context: Context, accountId: String): BillingStatus? {
    val prefs = SecurePrefs.open(context, BILLING_CACHE_PREFS)
    if (!prefs.contains(billingCacheKey(accountId, "premium"))) return null
    return BillingStatus(
        tier = prefs.getString(billingCacheKey(accountId, "tier"), "free") ?: "free",
        status = prefs.getString(billingCacheKey(accountId, "status"), "active") ?: "active",
        paymentMethod = prefs.getString(billingCacheKey(accountId, "payment_method"), "none") ?: "none",
        currentPeriodEnd = prefs.getString(billingCacheKey(accountId, "period_end"), null),
        cancelAtPeriodEnd = prefs.getBoolean(billingCacheKey(accountId, "cancel_at_end"), false),
        isPremium = prefs.getBoolean(billingCacheKey(accountId, "premium"), false),
        paymentState = prefs.getString(billingCacheKey(accountId, "payment_state"), "none") ?: "none",
        paymentMessage = prefs.getString(billingCacheKey(accountId, "payment_message"), null),
        pollAfterSeconds = prefs.getInt(billingCacheKey(accountId, "poll_after_seconds"), 0),
        payments = readCachedPurchaseHistory(prefs, accountId)
    )
}

private fun readCachedPurchaseHistory(prefs: android.content.SharedPreferences, accountId: String): List<PurchaseHistoryItem>? {
    val key = billingCacheKey(accountId, "payments")
    if (!prefs.contains(key)) return null
    val raw = prefs.getString(key, null) ?: return null
    return runCatching {
        ApiClient.gson.fromJson(raw, Array<PurchaseHistoryItem>::class.java)?.toList() ?: emptyList()
    }.getOrNull()
}

private fun writeCachedBillingStatus(
    context: Context,
    accountId: String,
    status: BillingStatus
) {
    val editor = SecurePrefs.open(context, BILLING_CACHE_PREFS)
        .edit()
        .putString(billingCacheKey(accountId, "tier"), status.tier)
        .putString(billingCacheKey(accountId, "status"), status.status)
        .putString(billingCacheKey(accountId, "payment_method"), status.paymentMethod)
        .putString(billingCacheKey(accountId, "period_end"), status.currentPeriodEnd)
        .putBoolean(billingCacheKey(accountId, "cancel_at_end"), status.cancelAtPeriodEnd)
        .putBoolean(billingCacheKey(accountId, "premium"), status.isPremium)
        .putString(billingCacheKey(accountId, "payment_state"), status.paymentState)
        .putString(billingCacheKey(accountId, "payment_message"), status.paymentMessage)
        .putInt(billingCacheKey(accountId, "poll_after_seconds"), status.pollAfterSeconds)
    val payments = status.payments
    if (payments != null) {
        editor.putString(billingCacheKey(accountId, "payments"), ApiClient.gson.toJson(payments))
    }
    editor.apply()
}

private fun clearBillingCache(context: Context) {
    SecurePrefs.open(context, BILLING_CACHE_PREFS).edit().clear().apply()
}

class MainActivity : ComponentActivity() {
    private lateinit var authRepo: AuthRepository
    private var peerCleanupJob: Job? = null
    private var reconnectJob: Job? = null
    private var billingReturnVersion by mutableIntStateOf(0)
    private var shieldOpenVersion by mutableIntStateOf(0)

    private fun handleBillingReturn(intent: Intent?) {
        val uri = intent?.data ?: return
        val isCustomSchemeReturn =
            uri.scheme == "veritasvpn" && uri.host == "billing" && uri.path == "/success"
        val isVerifiedAppLinkReturn =
            uri.scheme == "https" && uri.host == "veritasvpn.cloud" && uri.path == "/billing/app-return"
        if (isCustomSchemeReturn || isVerifiedAppLinkReturn) {
            // The deep link is intentionally data-free. Entitlement is always
            // re-read from the authenticated billing API before the UI changes.
            billingReturnVersion += 1
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        authRepo = AuthRepository(this)
        currentPeerId = VpnSettings.currentPeerId(this)
        handleBillingReturn(intent)
        if (intent?.getBooleanExtra(VeritasVpnService.EXTRA_OPEN_SHIELD, false) == true) {
            shieldOpenVersion += 1
        }

        setContent {
            VeritasVPNTheme {
                var user by remember { mutableStateOf(authRepo.getStoredUser()) }
                val context = LocalContext.current
                val scope = rememberCoroutineScope()
                val billingRepo = remember { BillingRepository(authRepo) }
                val storeBilling = remember { createStoreBilling(context.applicationContext, billingRepo) }
                DisposableEffect(storeBilling) {
                    storeBilling.connect()
                    onDispose { storeBilling.close() }
                }
                val restoringSavedVpnSession = remember(context) {
                    VeritasVpnService.hasSavedSession(context)
                }
                var connected by remember { mutableStateOf(false) }
                var connecting by remember { mutableStateOf(restoringSavedVpnSession) }
                var reconnecting by remember { mutableStateOf(false) }
                var userWantsConnected by remember { mutableStateOf(restoringSavedVpnSession) }
                var hadEstablishedSession by remember { mutableStateOf(restoringSavedVpnSession) }
                var reconnectAttempt by remember { mutableStateOf(0) }
                var hardReconnectRequested by remember { mutableStateOf(false) }
                var statusMsg by remember {
                    mutableStateOf(
                        if (restoringSavedVpnSession) "Restoring secure connection…" else null
                    )
                }
                var showPlans by remember { mutableStateOf(false) }
                var showVpnDisclosure by remember { mutableStateOf(false) }
                var showOnboardingDisclosure by rememberSaveable { mutableStateOf(false) }
                var onboardingStep by rememberSaveable { mutableStateOf(OnboardingGate.Step.SKIP) }
                var onboardingConsentIntent by remember { mutableStateOf<Intent?>(null) }
                var deletingAccount by remember { mutableStateOf(false) }
                var deleteAccountError by remember { mutableStateOf<String?>(null) }
                var showStealthSettings by remember { mutableStateOf(false) }
                var showShieldSettings by remember { mutableStateOf(false) }
                var showTunnelSettings by remember { mutableStateOf(false) }
                var showConnectionSettings by remember { mutableStateOf(false) }
                var showConnectionHistory by remember { mutableStateOf(false) }
                var showHelp by remember { mutableStateOf(false) }
                var showDiagnostics by remember { mutableStateOf(false) }
                var shareDiagnostics by remember { mutableStateOf(VpnSettings.shareDiagnostics(context)) }
                var lastError by remember { mutableStateOf(VpnSettings.lastError(context)) }
                var showKillSwitchRequired by remember { mutableStateOf(false) }
                var pendingConnectAfterKillSwitch by remember { mutableStateOf(false) }
                var killSwitchPromptShown by remember { mutableStateOf(false) }
                var showReleaseLockdown by remember { mutableStateOf(false) }
                var awaitingLockdownRelease by remember { mutableStateOf(false) }
                var releaseLockdownError by remember { mutableStateOf<String?>(null) }
                var lockdownEnabled by remember { mutableStateOf(false) }
                // Always-on lockdown disconnect UX: confirm before disconnecting,
                // and explain paused internet while disconnected under lockdown.
                var lockdownPauseState by remember {
                    mutableStateOf(cloud.veritasvpn.vpn.LockdownDisconnect.State.UNKNOWN)
                }
                var showLockdownDisconnectConfirm by remember { mutableStateOf(false) }
                var lockdownPausedSettingsError by remember { mutableStateOf<String?>(null) }
                val killSwitchRecheckGeneration = remember { intArrayOf(0) }
                var awaitingVpnConsent by remember { mutableStateOf(false) }
                var homeDrawn by remember { mutableStateOf(false) }
                var needsVpnConsent by remember { mutableStateOf(false) }
                var rxBytes by remember { mutableStateOf(0L) }
                var txBytes by remember { mutableStateOf(0L) }
                var handshakeMs by remember { mutableStateOf(0L) }
                var handshakeOk by remember { mutableStateOf(false) }
                var signInAgain by remember { mutableStateOf(false) }
                var reauthenticate by remember { mutableStateOf(false) }
                var awaitingAuthClear by remember { mutableStateOf(false) }
                var dnsBlockedCount by remember { mutableStateOf<Long?>(null) }
                var dnsBlockedBaseline by remember { mutableStateOf<Long?>(null) }
                var shieldBlocks by remember { mutableStateOf<cloud.veritasvpn.vpn.ShieldBlocks?>(null) }
                var shieldBanner by remember { mutableStateOf<String?>(null) }
                var shieldNoticePrefs by remember { mutableStateOf(VpnSettings.shieldNoticePrefs(context)) }
                var dnsGateway by remember { mutableStateOf<String?>(null) }
                var excludeLan by remember { mutableStateOf(VpnSettings.excludeLan(context)) }
                var bypassApps by remember { mutableStateOf(VpnSettings.bypassApps(context)) }
                var splitMode by remember { mutableStateOf(VpnSettings.splitTunnelMode(context)) }
                var includeApps by remember { mutableStateOf(VpnSettings.includeApps(context)) }
                var stealthMode by remember { mutableStateOf(VpnSettings.stealthMode(context)) }
                var shieldPolicy by remember { mutableStateOf(VpnSettings.shieldPolicy(context)) }
                var shieldControl by remember {
                    mutableStateOf(cloud.veritasvpn.vpn.ShieldControlStore.current(context, System.currentTimeMillis()))
                }
                var shieldPauseRetryTick by remember { mutableIntStateOf(0) }
                var shieldError by remember { mutableStateOf<String?>(null) }
                val shieldPauseLoopReady = true
                val shieldLastSyncRetryAt = remember { longArrayOf(0L) }
                // Shield pause: follow changes made by VeritasVpnService, end an
                // expired pause on start / foreground / each second while paused,
                // and retry a Shield change that has not reached the server yet.
                DisposableEffect(Unit) {
                    val listener: () -> Unit = {
                        scope.launch(Dispatchers.Main) {
                            val st = cloud.veritasvpn.vpn.ShieldControlStore.read(context)
                            shieldControl = st
                            shieldPolicy = st.live
                        }
                    }
                    cloud.veritasvpn.vpn.ShieldControlStore.addListener(listener)
                    onDispose { cloud.veritasvpn.vpn.ShieldControlStore.removeListener(listener) }
                }
                LaunchedEffect(shieldPauseLoopReady, shieldControl.pausedUntilEpochMs, shieldControl.syncPending, connected) {
                    while (true) {
                        val nowMs = System.currentTimeMillis()
                        val store = cloud.veritasvpn.vpn.ShieldControlStore
                        val before = store.read(context)
                        val restored = store.reconcile(context, nowMs)
                        val st = store.read(context)
                        if (st != shieldControl) {
                            shieldControl = st
                            shieldPolicy = st.live
                        }
                        shieldPauseRetryTick += 1
                        if (st.syncPending && connected && !currentPeerId.isNullOrBlank() &&
                            nowMs - shieldLastSyncRetryAt[0] >= 15_000L &&
                            (restored || before.syncPending)
                        ) {
                            shieldLastSyncRetryAt[0] = nowMs
                            val peerId = currentPeerId
                            val target = VpnSettings.shieldPolicy(context)
                            scope.launch(Dispatchers.IO) {
                                val ok = try {
                                    AuthenticatedApi.execute(authRepo, { token ->
                                        ApiClient.patch("/api/v1/wg/peers/$peerId", target.wireBody(), token)
                                    }) { res -> res.isSuccessful }
                                } catch (e: Exception) {
                                    if (e is kotlinx.coroutines.CancellationException) throw e
                                    false
                                }
                                if (ok && VpnSettings.shieldPolicy(context) == target) {
                                    store.setSyncPending(context, false)
                                    withContext(Dispatchers.Main) {
                                        shieldControl = store.read(context)
                                        if (shieldError == context.getString(R.string.shield_sync_pending)) shieldError = null
                                    }
                                }
                            }
                        }
                        // While disconnected the pending flag stays set until peer create
                        // sends the stored policy, or a retry PATCH succeeds.
                        
                        delay(if (st.pausedUntilEpochMs > 0L) 1_000L else 30_000L)
                        if (st.pausedUntilEpochMs <= 0L && !st.syncPending) break
                    }
                }

                val shieldWriteGeneration = remember { intArrayOf(0) }
                var appliedExcludeLan by remember { mutableStateOf(VpnSettings.excludeLan(context)) }
                var appliedBypassApps by remember { mutableStateOf(VpnSettings.bypassApps(context)) }
                var appliedSplitMode by remember { mutableStateOf(VpnSettings.splitTunnelMode(context)) }
                var appliedIncludeApps by remember { mutableStateOf(VpnSettings.includeApps(context)) }
                var appliedStealthMode by remember { mutableStateOf(VpnSettings.stealthMode(context)) }
                var transport by remember { mutableStateOf("") }
                var blockedClock by remember { mutableStateOf(BlockedNetworkNotice.Clock()) }
                var blockedDismissed by remember { mutableStateOf(false) }
                var blockedStep by remember { mutableStateOf(BlockedNetworkNotice.Step()) }
                var blockedAttemptStartedMs by remember { mutableLongStateOf(0L) }
                LaunchedEffect(connecting, reconnecting) {
                    if (connecting || reconnecting) {
                        blockedAttemptStartedMs = System.currentTimeMillis()
                        blockedClock = BlockedNetworkNotice.Clock()
                    }
                }
                LaunchedEffect(
                    connecting,
                    reconnecting,
                    connected,
                    handshakeOk,
                    handshakeMs,
                    rxBytes,
                    transport,
                    stealthMode,
                    blockedDismissed,
                    blockedAttemptStartedMs,
                ) {
                    val live = connecting || reconnecting || (connected && !handshakeOk)
                    if (!live) {
                        blockedClock = BlockedNetworkNotice.Clock()
                        blockedStep = BlockedNetworkNotice.Step()
                        if (!connecting && !connected && !reconnecting) blockedDismissed = false
                        return@LaunchedEffect
                    }
                    while (isActive) {
                        val validated = withContext(Dispatchers.IO) {
                            ValidatedNetworks.deviceHasInternet(context)
                        }
                        val sample = BlockedNetworkNotice.Sample(
                            nowMs = System.currentTimeMillis(),
                            connecting = connecting,
                            reconnecting = reconnecting,
                            connected = connected,
                            handshakeOk = handshakeOk,
                            handshakeMs = handshakeMs,
                            attemptStartedMs = blockedAttemptStartedMs,
                            rxBytes = rxBytes,
                            networkValidated = validated,
                            alreadyStealth = transport == "stealth" || stealthMode == StealthMode.STEALTH,
                            dismissed = blockedDismissed,
                            clock = blockedClock,
                        )
                        val step = BlockedNetworkNotice.advance(sample)
                        blockedClock = step.clock
                        blockedStep = step
                        if (BlockedNetworkNotice.handshakeSucceeded(sample)) blockedDismissed = false
                        delay(500)
                    }
                }
                var billingStatus by remember { mutableStateOf<BillingStatus?>(null) }
                var billingSettled by remember { mutableStateOf(false) }
                var billingRefreshing by remember { mutableStateOf(false) }
                val billingRefreshInFlight = remember { intArrayOf(0) }
                val billingRefreshGeneration = remember { intArrayOf(0) }
                var cancellationInProgress by remember { mutableStateOf(false) }
                var billingError by remember { mutableStateOf<String?>(null) }
                var purchaseHistoryFailed by remember { mutableStateOf(false) }
                var checkoutMethod by remember { mutableStateOf<String?>(null) }
                var checkoutUrl by remember { mutableStateOf<String?>(null) }
                var playPurchasePending by remember { mutableStateOf(false) }
                var waitingForCheckoutSettlement by remember { mutableStateOf(false) }
                var trialOffers by remember { mutableStateOf<Map<String, cloud.veritasvpn.billing.TrialOffer>>(emptyMap()) }
                var planPrices by remember { mutableStateOf<Map<String, PlayPlanPrice>?>(null) }
                val observedBillingReturnVersion = billingReturnVersion

                fun disconnectVpnService() {
                    // startService, not startForegroundService. A foreground
                    // start that does not call startForeground in time is a
                    // process-killing RuntimeException on API 36.
                    VeritasVpnService.markSessionEnded()
                    runCatching {
                        context.startService(
                            Intent(context, VeritasVpnService::class.java).apply {
                                action = VeritasVpnService.ACTION_DISCONNECT
                            },
                        )
                    }
                    connected = false
                    connecting = false
                    reconnecting = false
                    rxBytes = 0
                    txBytes = 0
                    handshakeMs = 0
                    dnsBlockedCount = null
                    dnsBlockedBaseline = null
                    shieldBlocks = null
                    shieldBanner = null
                    dnsGateway = null
                    transport = ""
                }

                fun cancelReconnect() {
                    reconnectJob?.cancel()
                    reconnectJob = null
                    connectJob?.cancel()
                    connectJob = null
                    reconnecting = false
                    hardReconnectRequested = false
                    reconnectAttempt = 0
                }

                fun deletePeerBestEffort(peerId: String?) {
                    VpnSettings.clearSession(context)
                    if (peerId.isNullOrBlank()) return
                    // Capture the token before a local sign-out clears secure storage.
                    // Peer revocation is best-effort and must never hold up returning the
                    // user to the sign-in screen.
                    val accessToken = authRepo.getAccessToken()?.takeIf { it.isNotBlank() } ?: return
                    peerCleanupJob = scope.launch(Dispatchers.IO) {
                        try {
                            // The normal client's pooled socket is blackholed once
                            // lockdown keeps the interface and userspace is off.
                            // Skip the delete rather than wait out that read.
                            // The next peer POST upserts this device.
                            val held = VeritasVpnService.interfaceHeld()
                            val protected = if (held) VeritasVpnService.provisioningClient() else null
                            if (held && protected == null) return@launch
                            ApiClient.delete(
                                "/api/v1/wg/peers/$peerId",
                                accessToken,
                                httpClient = protected,
                            ).close()
                        } catch (_: Exception) {
                        }
                    }
                }

                fun clearLocalSessionUi() {
                    authRepo.signOut()
                    billingStatus = null
                    billingSettled = false
                    checkoutUrl = null
                    billingError = null
                    purchaseHistoryFailed = false
                    checkoutMethod = null
                    playPurchasePending = false
                    trialOffers = emptyMap()
                    planPrices = null
                    showPlans = false
                    showStealthSettings = false
                    showShieldSettings = false
                    showTunnelSettings = false
                    showConnectionSettings = false
                    showConnectionHistory = false
                    showHelp = false
                    showDiagnostics = false
                    user = null
                }

                val disconnectNoteGeneration = remember { intArrayOf(0) }

                /**
                 * Fresh Always-on read for the disconnect line. The live service
                 * wins when this process still has one. Settings are the fallback.
                 * [VpnService.prepare] is not called.
                 */
                suspend fun readDisconnectLockdownState(): DisconnectUi.Note {
                    val settings = withContext(Dispatchers.IO) {
                        VpnKillSwitch.readSight(
                            context,
                            vpnPrepared = false,
                            allowPrepare = false,
                        )
                    }
                    val service = withContext(Dispatchers.IO) {
                        VeritasVpnService.readServiceLockdown()
                    }
                    return DisconnectUi.lockdownNote(
                        settings = settings,
                        serviceAlwaysOn = service?.first,
                        serviceLockdown = service?.second,
                    )
                }

                fun applyDisconnectNote(state: DisconnectUi.Note, afterDisconnect: Boolean) {
                    if (connected || connecting || reconnecting || userWantsConnected) return
                    when (state) {
                        DisconnectUi.Note.On -> lockdownEnabled = true
                        DisconnectUi.Note.Off -> lockdownEnabled = false
                        DisconnectUi.Note.Unknown -> Unit
                    }
                    val current = statusMsg
                    val replaceAssertion = afterDisconnect ||
                        current == DisconnectUi.LOCKDOWN_NOTE ||
                        current == DisconnectUi.CHECK_NOTE
                    if (!replaceAssertion) return
                    statusMsg = DisconnectUi.textFor(state, replaceAssertion = true)
                }

                /**
                 * Re-read on disconnect and whenever the activity comes back,
                 * including a return from system VPN settings. The first off
                 * read clears the line. A few later reads cover a setting that
                 * publishes just after the screen closes.
                 */
                fun refreshDisconnectLockdownNote(afterDisconnect: Boolean) {
                    if (connected || connecting || reconnecting || userWantsConnected) return
                    val showing = statusMsg == DisconnectUi.LOCKDOWN_NOTE ||
                        statusMsg == DisconnectUi.CHECK_NOTE
                    if (!afterDisconnect && !showing) return
                    val generation = ++disconnectNoteGeneration[0]
                    scope.launch {
                        var reads = 0
                        while (reads < VpnKillSwitch.RECHECK_ATTEMPTS) {
                            if (generation != disconnectNoteGeneration[0]) return@launch
                            val state = readDisconnectLockdownState()
                            if (generation != disconnectNoteGeneration[0]) return@launch
                            applyDisconnectNote(state, afterDisconnect)
                            if (state == DisconnectUi.Note.Off) return@launch
                            if (connected || connecting || reconnecting || userWantsConnected) return@launch
                            reads += 1
                            if (reads >= VpnKillSwitch.RECHECK_ATTEMPTS) return@launch
                            delay(VpnKillSwitch.RECHECK_DELAY_MS)
                        }
                    }
                }

                /**
                 * Re-reads Always-on lockdown for the disconnect prompt, the
                 * paused-internet notice and the widget. Runs off the main
                 * thread. A few repeats cover a setting that publishes just
                 * after Android VPN settings closes.
                 */
                fun refreshLockdownPauseState(repeat: Boolean = false) {
                    scope.launch {
                        var reads = 0
                        while (true) {
                            val state = withContext(Dispatchers.IO) {
                                runCatching { cloud.veritasvpn.vpn.LockdownStateStore.read(context) }
                                    .getOrDefault(cloud.veritasvpn.vpn.LockdownDisconnect.State.UNKNOWN)
                            }
                            lockdownPauseState = state
                            reads += 1
                            if (!repeat || reads >= VpnKillSwitch.RECHECK_ATTEMPTS) break
                            if (state == cloud.veritasvpn.vpn.LockdownDisconnect.State.OFF) break
                            delay(VpnKillSwitch.RECHECK_DELAY_MS)
                        }
                        runCatching { cloud.veritasvpn.vpn.SurfaceRefresh.refresh(context) }
                    }
                }

                fun noteIntentionalDisconnect() {
                    // The circle tap stays in the app. Always-on cannot be
                    // cleared from here. Do not read lockdown with
                    // VpnService.prepare, and do not open system settings.
                    val presentation = DisconnectUi.afterCircleTap(lockdownEnabled)
                    showReleaseLockdown = false
                    awaitingLockdownRelease = false
                    releaseLockdownError = null
                    if (!presentation.leavesApp && !presentation.callsPrepare && !presentation.launchSettings) {
                        refreshDisconnectLockdownNote(afterDisconnect = true)
                    }
                    refreshLockdownPauseState(repeat = true)
                }

                fun performLocalSignOut() {
                    userWantsConnected = false
                    hadEstablishedSession = false
                    cancelReconnect()
                    deletePeerBestEffort(peerIdForDisconnect())
                    disconnectVpnService()
                    // Local sign-out must be immediate. Network cleanup continues in the
                    // background so a delayed request cannot leave the app authenticated.
                    clearLocalSessionUi()
                    noteIntentionalDisconnect()
                }

                fun handleSessionExpired() {
                    performLocalSignOut()
                }

                fun applyShieldControlChange(
                    userInitiated: Boolean,
                    action: (cloud.veritasvpn.vpn.ShieldControlState, Long) -> cloud.veritasvpn.vpn.ShieldTransition,
                ) {
                    val store = cloud.veritasvpn.vpn.ShieldControlStore
                    val before = store.current(context, System.currentTimeMillis())
                    val transition = store.apply(context, System.currentTimeMillis(), action)
                    val gen = ++shieldWriteGeneration[0]
                    shieldControl = transition.state
                    shieldPolicy = transition.state.live
                    shieldError = null
                    if (!transition.changed && transition.syncPolicy == null) return
                    val target = transition.state.live
                    val peerId = currentPeerId
                    if (peerId.isNullOrBlank() || !connected) {
                        // Saved on this device. Peer create sends it on the next connect.
                        store.setSyncPending(context, false)
                        shieldControl = store.read(context)
                        return
                    }
                    scope.launch(Dispatchers.IO) {
                        var rejected = false
                        var failed = false
                        try {
                            val ok = AuthenticatedApi.execute(authRepo, { token ->
                                ApiClient.patch("/api/v1/wg/peers/$peerId", target.wireBody(), token)
                            }) { res ->
                                if (!res.isSuccessful && res.code in 400..499) rejected = true
                                res.isSuccessful
                            }
                            failed = !ok
                        } catch (e: Exception) {
                            if (e is kotlinx.coroutines.CancellationException) throw e
                            if (e is SessionExpiredException) {
                                withContext(Dispatchers.Main) { handleSessionExpired() }
                                return@launch
                            }
                            failed = true
                        }
                        if (gen != shieldWriteGeneration[0]) return@launch
                        if (failed && rejected && userInitiated) {
                            // The server refused the change: put the previous state back.
                            store.apply(context, System.currentTimeMillis()) { _, _ ->
                                cloud.veritasvpn.vpn.ShieldTransition(before.copy(syncPending = false), null, true)
                            }
                            withContext(Dispatchers.Main) {
                                val restored = store.read(context)
                                shieldControl = restored
                                shieldPolicy = restored.live
                                shieldError = context.getString(R.string.shield_update_failed)
                            }
                            return@launch
                        }
                        // Offline or the server did not answer: keep the saved change and
                        // retry on the next foreground, timer tick or connect.
                        store.setSyncPending(context, failed)
                        withContext(Dispatchers.Main) {
                            shieldControl = store.read(context)
                            if (failed) shieldError = context.getString(R.string.shield_sync_pending)
                        }
                    }
                }


                fun ensureSessionFresh() {
                    scope.launch(Dispatchers.IO) {
                        if (user != null && !authRepo.validateSessionOnResume()) {
                            withContext(Dispatchers.Main) { handleSessionExpired() }
                        }
                    }
                }

                fun refreshBilling(force: Boolean = false, silent: Boolean = false) {
                    if (user == null) return
                    // A silent read (account open, or the once-a-minute poll)
                    // must not stack on a request already in flight, and must
                    // not swap the screen for a spinner or an error.
                    if (silent) {
                        if (billingRefreshInFlight[0] > 0) return
                    } else if (billingRefreshing && !force) {
                        return
                    }
                    billingRefreshInFlight[0] += 1
                    val generation = ++billingRefreshGeneration[0]
                    val showIndicator = !silent
                    if (showIndicator) {
                        billingRefreshing = true
                        billingError = null
                    }
                    scope.launch {
                        try {
                            val status = withTimeout(8_000) {
                                withContext(Dispatchers.IO) {
                                    billingRepo.status()
                                }
                            }
                            if (generation != billingRefreshGeneration[0]) return@launch
                            val shown = AccountBillingRefresh.apply(
                                current = AccountBillingRefresh.Shown(
                                    status = billingStatus,
                                    error = billingError,
                                    historyFailed = purchaseHistoryFailed,
                                    refreshing = billingRefreshing,
                                ),
                                loaded = status,
                                failureMessage = null,
                                silent = silent,
                                showIndicator = showIndicator,
                            )
                            billingStatus = shown.status
                            billingError = shown.error
                            purchaseHistoryFailed = shown.historyFailed
                            billingRefreshing = shown.refreshing
                            billingSettled = true
                            writeCachedBillingStatus(context, user!!.accountId, status)
                        } catch (e: Exception) {
                            if (e is CancellationException && e !is TimeoutCancellationException) throw e
                            if (e is SessionExpiredException) {
                                handleSessionExpired()
                                return@launch
                            }
                            if (generation != billingRefreshGeneration[0]) return@launch
                            // A failed read is not a free plan. Installing the
                            // default status makes the home say Premium required
                            // before the account endpoint has answered. Keep the
                            // last status and purchase history, and do not surface
                            // a raw exception or timeout.
                            val shown = AccountBillingRefresh.apply(
                                current = AccountBillingRefresh.Shown(
                                    status = billingStatus,
                                    error = billingError,
                                    historyFailed = purchaseHistoryFailed,
                                    refreshing = billingRefreshing,
                                ),
                                loaded = null,
                                failureMessage = cloud.veritasvpn.api.UserFacingError.toUserMessage(e, context),
                                silent = silent,
                                showIndicator = showIndicator,
                            )
                            billingStatus = shown.status
                            billingError = shown.error
                            purchaseHistoryFailed = shown.historyFailed
                            billingRefreshing = shown.refreshing
                        } finally {
                            if (billingRefreshInFlight[0] > 0) billingRefreshInFlight[0] -= 1
                            if (showIndicator && generation == billingRefreshGeneration[0]) {
                                billingRefreshing = false
                            }
                        }
                    }
                }

                fun storeCallbacks(): StoreBillingCallbacks = object : StoreBillingCallbacks {
                    override fun onCheckoutUrl(url: String) {
                        checkoutUrl = url
                        checkoutMethod = null
                    }

                    override fun onPending(message: String) {
                        playPurchasePending = true
                        billingError = null
                        checkoutMethod = null
                    }

                    override fun onVerified() {
                        playPurchasePending = false
                        checkoutMethod = null
                        billingError = null
                        refreshBilling(force = true)
                    }

                    override fun onError(message: String) {
                        playPurchasePending = false
                        checkoutMethod = null
                        billingError = message
                    }

                    override fun onSessionExpired() {
                        checkoutMethod = null
                        handleSessionExpired()
                    }
                }

                fun startStorePurchase(planId: String) {
                    val accountId = user?.accountId ?: return
                    if (checkoutMethod != null) return
                    val activity = context as? Activity ?: return
                    checkoutMethod = "store"
                    billingError = null
                    val trialAllowed = billingStatus?.trialEligible == true && trialOffers.containsKey(planId)
                    storeBilling.purchase(activity, planId, accountId, storeCallbacks(), trialAllowed)
                }

                LaunchedEffect(user?.accountId, showPlans) {
                    val current = user ?: return@LaunchedEffect
                    if (!current.email.isNullOrBlank()) return@LaunchedEffect
                    val refreshed = withContext(Dispatchers.IO) { authRepo.refreshStoredEmail() }
                    if (!refreshed?.email.isNullOrBlank()) user = refreshed
                }

                LaunchedEffect(user?.accountId) {
                    if (user != null) {
                        // A cached free plan must not become "Premium required"
                        // before this sign-in's status read. A cached Premium
                        // plan can show immediately, then the read confirms it.
                        val cached = readCachedBillingStatus(context, user!!.accountId)
                        billingSettled = false
                        billingStatus = cached?.takeIf { PlanEntitlement.grantsPremium(it) }
                        billingRefreshing = false
                        refreshBilling()
                        if (BuildConfig.PLAY_BILLING) {
                            storeBilling.restore(user!!.accountId, storeCallbacks())
                        }
                    }
                }

                LaunchedEffect(observedBillingReturnVersion, user?.accountId) {
                    if (observedBillingReturnVersion > 0 && user != null) {
                        // A billing deep link is a native completion event, not
                        // a request to keep displaying the browser checkout.
                        checkoutUrl = null
                        waitingForCheckoutSettlement = true
                        billingError = null
                        showPlans = true
                        // Do not wait for the polling interval after BTCPay
                        // returns. Fetch the authoritative account status now.
                        refreshBilling(force = true)
                    }
                }

                val billingPollDelayMs = (
                    billingStatus?.pollAfterSeconds?.coerceIn(3, 30) ?: 3
                ) * 1000L
                val pendingPaymentNeedsPolling = billingStatus?.paymentState in setOf(
                    "awaiting_payment",
                    "awaiting_confirmation",
                    "checking"
                )

                LaunchedEffect(
                    checkoutUrl,
                    waitingForCheckoutSettlement,
                    pendingPaymentNeedsPolling,
                    billingPollDelayMs
                ) {
                    // A process/activity recreation can happen while Android is
                    // returning from BTCPay.  Continue the account-scoped
                    // reconciliation whenever the API says a payment is pending,
                    // rather than relying only on in-memory checkout state.
                    while (
                        (checkoutUrl != null || waitingForCheckoutSettlement || pendingPaymentNeedsPolling) &&
                            user != null
                    ) {
                        kotlinx.coroutines.delay(billingPollDelayMs)
                        try {
                            val status = withTimeout(7_000) {
                                withContext(Dispatchers.IO) {
                                    billingRepo.status()
                                }
                            }
                            billingStatus = status
                            billingSettled = true
                            writeCachedBillingStatus(context, user!!.accountId, status)
                            purchaseHistoryFailed = false
                            if (status.isPremium) {
                                checkoutUrl = null
                                waitingForCheckoutSettlement = false
                                showPlans = true
                                billingError = null
                            } else if (status.paymentState == "failed") {
                                waitingForCheckoutSettlement = false
                                billingError = status.paymentMessage
                            }
                        } catch (e: Exception) {
                            if (e is SessionExpiredException) {
                                handleSessionExpired()
                                return@LaunchedEffect
                            }
                        }
                    }
                }

                fun cancelSubscription() {
                    if (cancellationInProgress) return
                    cancellationInProgress = true
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) {
                                billingRepo.cancel()
                            }
                            billingStatus = withContext(Dispatchers.IO) {
                                billingRepo.status()
                            }
                        } catch (e: Exception) {
                            if (e is SessionExpiredException) {
                                handleSessionExpired()
                                return@launch
                            }
                            billingError = cloud.veritasvpn.api.UserFacingError.toUserMessage(e, context)
                        } finally { cancellationInProgress = false }
                    }
                }

                var pendingNotificationStart by remember { mutableStateOf(false) }
                var pendingNotificationReconnect by remember { mutableStateOf(false) }

                fun showKillSwitchBlock() {
                    killSwitchPromptShown = true
                    pendingConnectAfterKillSwitch = true
                    showKillSwitchRequired = true
                    connecting = false
                    reconnecting = false
                    userWantsConnected = false
                    statusMsg = null
                }

                fun clearKillSwitchPrompt() {
                    killSwitchPromptShown = false
                    pendingConnectAfterKillSwitch = false
                    showKillSwitchRequired = false
                }

                /**
                 * Settings plus the live service. [VpnService.prepare] is not
                 * called: it can revoke the tunnel or open the consent screen.
                 * A missing service is not ready, and does not count as off
                 * when settings already say the switches are on.
                 */
                suspend fun readLockdownCombined(vpnPrepared: Boolean): Boolean {
                    val settingsOn = withContext(Dispatchers.IO) {
                        VpnKillSwitch.isLockdownEnabled(
                            context,
                            vpnPrepared = vpnPrepared,
                            allowPrepare = false,
                        )
                    }
                    val service = withContext(Dispatchers.IO) {
                        VeritasVpnService.readServiceLockdown()
                    }
                    return VpnKillSwitch.lockdownFromSources(
                        settingsOn = settingsOn,
                        serviceAlwaysOn = service?.first,
                        serviceLockdown = service?.second,
                    )
                }

                /**
                 * Returns on the first true read. Later reads run only while
                 * every read is off. Null when a newer recheck owns the attempt,
                 * so this one cannot show the dialog.
                 */
                suspend fun awaitLockdown(vpnPrepared: Boolean, generation: Int): Boolean? {
                    var reads = 0
                    while (reads < VpnKillSwitch.RECHECK_ATTEMPTS) {
                        if (generation != killSwitchRecheckGeneration[0]) return null
                        if (readLockdownCombined(vpnPrepared)) return true
                        reads += 1
                        if (reads >= VpnKillSwitch.RECHECK_ATTEMPTS) break
                        delay(VpnKillSwitch.RECHECK_DELAY_MS)
                    }
                    if (generation != killSwitchRecheckGeneration[0]) return null
                    return false
                }

                fun markReconnectNeeded() {
                    // Product rule: after Connect, never auto-tear the session.
                    if (!userWantsConnected || !hadEstablishedSession) {
                        if (!hadEstablishedSession) userWantsConnected = false
                        reconnecting = false
                        hardReconnectRequested = false
                        return
                    }
                    Log.i("VeritasVPN", "Ignoring auto-reconnect; session stays intended")
                    reconnecting = false
                    hardReconnectRequested = false
                    connected = true
                    connecting = false
                    statusMsg = null
                }

                val notificationPermissionLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission()
                ) {
                    val shouldStart = pendingNotificationStart
                    val isReconnect = pendingNotificationReconnect
                    pendingNotificationStart = false
                    pendingNotificationReconnect = false
                    if (!shouldStart) return@rememberLauncherForActivityResult
                    if (!userWantsConnected && !isReconnect) return@rememberLauncherForActivityResult
                    startConnection(
                        context, scope,
                        setStatus = { msg -> statusMsg = msg },
                        setConnecting = { connecting = it },
                        isReconnect = isReconnect,
                        onFailure = { markReconnectNeeded() },
                        onSessionExpired = { handleSessionExpired() },
                        onDnsGateway = {
                            dnsGateway = it
                            dnsBlockedBaseline = null
                        },
                        shouldContinue = { userWantsConnected },
                    )
                }

                // Assigned after applyLockdownPrompt. startVpnAfterPermissions is
                // declared first because the prompt calls it, and the prompt is
                // declared later because it calls this function.
                val lockdownPrompt = arrayOf<(Boolean, Boolean) -> Unit>({ _, _ -> })

                fun startVpnAfterPermissions(
                    isReconnect: Boolean = false,
                    lockdownVerified: Boolean = false,
                ) {
                    // VPN consent is already granted here. The tunnel still does
                    // not start until Always-on + Block connections without VPN
                    // are on for this package. Callers that just finished a
                    // recheck pass lockdownVerified so this does not read again.
                    if (!lockdownVerified) {
                        val generation = ++killSwitchRecheckGeneration[0]
                        scope.launch {
                            val enabled = awaitLockdown(vpnPrepared = true, generation)
                                ?: return@launch
                            if (!userWantsConnected && !isReconnect) return@launch
                            lockdownPrompt[0](enabled, isReconnect)
                        }
                        return
                    }
                    val notificationManager =
                        context.getSystemService(NotificationManager::class.java)
                    val permissionPrefs = SecurePrefs.open(
                        context,
                        "veritasvpn_permissions"
                    )
                    val promptAlreadyShown = permissionPrefs.getBoolean(
                        "notification_permission_prompted",
                        false
                    )
                    val needsNotificationPermission =
                        Build.VERSION.SDK_INT >= 33 &&
                            notificationManager != null &&
                            !notificationManager.areNotificationsEnabled() &&
                            !promptAlreadyShown
                    if (needsNotificationPermission) {
                        permissionPrefs.edit()
                            .putBoolean("notification_permission_prompted", true)
                            .apply()
                        pendingNotificationStart = true
                        pendingNotificationReconnect = isReconnect
                        notificationPermissionLauncher.launch(
                            Manifest.permission.POST_NOTIFICATIONS
                        )
                    } else {
                        startConnection(
                            context, scope,
                            setStatus = { msg -> statusMsg = msg },
                            setConnecting = { connecting = it },
                            isReconnect = isReconnect,
                            onFailure = { markReconnectNeeded() },
                            onSessionExpired = { handleSessionExpired() },
                            onDnsGateway = {
                                dnsGateway = it
                                dnsBlockedBaseline = null
                            },
                            shouldContinue = { userWantsConnected },
                        )
                    }
                }

                fun applyLockdownPrompt(enabled: Boolean, isReconnect: Boolean = false) {
                    when (VpnKillSwitch.promptAfterRecheck(enabled, killSwitchPromptShown)) {
                        VpnKillSwitch.Prompt.CONTINUE -> {
                            // The attempt has passed the gate. Keep the slot
                            // consumed so a later stale off cannot show the dialog.
                            killSwitchPromptShown = true
                            pendingConnectAfterKillSwitch = false
                            showKillSwitchRequired = false
                            userWantsConnected = true
                            connecting = true
                            reconnecting = false
                            statusMsg = null
                            startVpnAfterPermissions(
                                isReconnect = isReconnect,
                                lockdownVerified = true,
                            )
                        }
                        VpnKillSwitch.Prompt.SHOW -> showKillSwitchBlock()
                        VpnKillSwitch.Prompt.ALREADY_SHOWN -> Unit
                    }
                }
                lockdownPrompt[0] = { enabled, isReconnect ->
                    applyLockdownPrompt(enabled, isReconnect)
                }

                val vpnPermissionLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.StartActivityForResult()
                ) { result ->
                    awaitingVpnConsent = false
                    needsVpnConsent = false
                    if (result.resultCode == Activity.RESULT_OK) {
                        statusMsg = null
                        // If we're in onboarding mode, just mark onboarding as done and go to dashboard.
                        // Don't start a connection.
                        if (showOnboardingDisclosure) {
                            VpnSettings.setOnboardingVpnDone(context, true)
                            showOnboardingDisclosure = false
                            onboardingConsentIntent = null
                            return@rememberLauncherForActivityResult
                        }
                        scope.launch {
                            if (!userWantsConnected) return@launch
                            val generation = ++killSwitchRecheckGeneration[0]
                            val enabled = awaitLockdown(vpnPrepared = true, generation)
                                ?: return@launch
                            if (!userWantsConnected) return@launch
                            applyLockdownPrompt(enabled)
                        }
                    } else {
                        // If we're in onboarding mode, mark onboarding as done even on cancel.
                        // Don't nag the user; they can still connect later via the circle.
                        if (showOnboardingDisclosure) {
                            VpnSettings.setOnboardingVpnDone(context, true)
                            showOnboardingDisclosure = false
                            onboardingConsentIntent = null
                            return@rememberLauncherForActivityResult
                        }
                        connecting = false
                        reconnecting = false
                        userWantsConnected = false
                        statusMsg = "VPN permission not granted."
                    }
                }

                LaunchedEffect(connecting, awaitingVpnConsent) {
                    if (connecting && !awaitingVpnConsent) {
                        // First-connect only. Never timeout-disconnect an established session.
                        // The system VPN consent dialog is excluded: it can sit open while
                        // the user reads it, and it is not a tunnel attempt yet.
                        kotlinx.coroutines.delay(25_000)
                        val stableEstablished = VpnSettings.sessionEstablishedAt(context) > 0L
                        if (connecting && !hadEstablishedSession && !stableEstablished && !awaitingVpnConsent) {
                            connecting = false
                            userWantsConnected = false
                            statusMsg = EndpointRefresh.GIVE_UP_MESSAGE
                            runCatching {
                                context.startService(
                                    Intent(context, VeritasVpnService::class.java).apply {
                                        action = VeritasVpnService.ACTION_DISCONNECT
                                    }
                                )
                            }
                            peerIdForDisconnect()?.let { timedOutPeerId ->
                                peerCleanupJob = scope.launch(Dispatchers.IO) {
                                    runCatching {
                                        AuthenticatedApi.execute(authRepo, { token ->
                                            ApiClient.delete("/api/v1/wg/peers/$timedOutPeerId", token)
                                        }) { it.close() }
                                    }
                                }
                            }
                        } else if (connecting && (hadEstablishedSession || stableEstablished)) {
                            connecting = false
                            reconnecting = false
                            connected = true
                            hadEstablishedSession = true
                            statusMsg = null
                        }
                    }
                }

                DisposableEffect(context) {
                    val receiver = object : BroadcastReceiver() {
                        override fun onReceive(ctx: Context?, intent: Intent?) {
                            when (intent?.action) {
                                VeritasVpnService.ACTION_STATE -> {
                                    if (intent.getBooleanExtra(
                                            VeritasVpnService.EXTRA_NEEDS_VPN_CONSENT,
                                            false,
                                        )
                                    ) {
                                        // Restore could not open the tun. Ask only
                                        // after the home frame, from this activity.
                                        needsVpnConsent = true
                                        connecting = false
                                        if (statusMsg == "Restoring secure connection…") statusMsg = null
                                    }
                                    val nowConnected =
                                        intent.getBooleanExtra(VeritasVpnService.EXTRA_CONNECTED, false)
                                    val error = intent.getStringExtra(VeritasVpnService.EXTRA_ERROR)
                                    val svcReconnecting =
                                        intent.getBooleanExtra(VeritasVpnService.EXTRA_RECONNECTING, false)
                                    val svcHandshakeOk =
                                        intent.getBooleanExtra(VeritasVpnService.EXTRA_HANDSHAKE_OK, false)
                                    val svcSignInAgain =
                                        intent.getBooleanExtra(VeritasVpnService.EXTRA_SIGN_IN_AGAIN, false)
                                    if (nowConnected) {
                                        if (!userWantsConnected &&
                                            intent.getBooleanExtra(VeritasVpnService.EXTRA_AUTO_CONNECTED, false) &&
                                            VeritasVpnService.hasSavedSession(context)
                                        ) {
                                            // Wi-Fi auto-connect or the Quick Settings tile started
                                            // a new session after Disconnect. Accept it.
                                            userWantsConnected = true
                                        }
                                        if (!userWantsConnected) {
                                            // User already tapped Disconnect; ignore a late
                                            // service broadcast that would re-arm the session.
                                            return
                                        }
                                        connected = true
                                        connecting = false
                                        // The service's reconnecting flag drives the UI label,
                                        // but does not cancel the activity's reconnectJob logic.
                                        val signInView = SignInAgainSignal.merge(
                                            showing = signInAgain,
                                            awaitingClear = awaitingAuthClear,
                                            broadcast = svcSignInAgain,
                                        )
                                        signInAgain = signInView.showing
                                        awaitingAuthClear = signInView.awaitingClear
                                        reconnecting = svcReconnecting && !signInAgain
                                        hardReconnectRequested = false
                                        reconnectAttempt = 0
                                        reconnectJob?.cancel()
                                        reconnectJob = null
                                        userWantsConnected = true
                                        hadEstablishedSession = true
                                        // Copy the in-memory tunnel prefs. Re-opening
                                        // encrypted storage here runs on the main thread
                                        // and freezes the hero pulse until Protected paints.
                                        appliedExcludeLan = excludeLan
                                        appliedBypassApps = bypassApps
                                        appliedSplitMode = splitMode
                                        appliedIncludeApps = includeApps
                                        appliedStealthMode = stealthMode
                                        intent.getStringExtra(VeritasVpnService.EXTRA_TRANSPORT)
                                            ?.let { transport = it }
                                        handshakeOk = svcHandshakeOk
                                        val stealthDetail = intent.getStringExtra(
                                            VeritasVpnService.EXTRA_STEALTH_DETAIL,
                                        )
                                        statusMsg = when {
                                            signInAgain -> ControlPlane.SIGN_IN_AGAIN
                                            else -> StealthDial.statusLine(
                                                svcReconnecting,
                                                svcHandshakeOk,
                                                error,
                                                stealthDetail,
                                            )
                                        }
                                        rememberStealthDetail(context, stealthDetail, lastError) { lastError = it }
                                    } else if (!nowConnected &&
                                        intent.getBooleanExtra(VeritasVpnService.EXTRA_USER_ENDED, false) &&
                                        userWantsConnected &&
                                        !VeritasVpnService.hasSavedSession(context)
                                    ) {
                                        // Disconnected from the Quick Settings tile.
                                        connected = false
                                        connecting = false
                                        reconnecting = false
                                        userWantsConnected = false
                                        hadEstablishedSession = false
                                        transport = ""
                                        statusMsg = null
                                    } else if (error != null && error.contains("revoked", ignoreCase = true)) {
                                        connected = false
                                        connecting = false
                                        reconnecting = false
                                        signInAgain = false
                                        awaitingAuthClear = false
                                        userWantsConnected = false
                                        hadEstablishedSession = false
                                        transport = ""
                                        statusMsg = error
                                        peerIdForDisconnect()
                                    } else if (userWantsConnected && hadEstablishedSession) {
                                        // Ignore unintended disconnects — stay connected in UI.
                                        connected = true
                                        connecting = false
                                        reconnecting = svcReconnecting
                                        hardReconnectRequested = false
                                        val stealthDetail = intent.getStringExtra(
                                            VeritasVpnService.EXTRA_STEALTH_DETAIL,
                                        )
                                        statusMsg = StealthDial.statusLine(
                                            svcReconnecting,
                                            handshakeOk,
                                            error,
                                            stealthDetail,
                                        )
                                        rememberStealthDetail(context, stealthDetail, lastError) { lastError = it }
                                    } else {
                                        connected = false
                                        connecting = false
                                        reconnecting = false
                                        rxBytes = 0
                                        txBytes = 0
                                        handshakeMs = 0
                                        dnsBlockedCount = null
                                        dnsBlockedBaseline = null
                                        shieldBlocks = null
                                        shieldBanner = null
                                        dnsGateway = null
                                        transport = ""
                                        signInAgain = false
                                        awaitingAuthClear = false
                                        statusMsg = DisconnectUi.keepDisconnectNote(error, statusMsg)
                                    }
                                }
                                VeritasVpnService.ACTION_SHIELD -> {
                                    if (intent.hasExtra(VeritasVpnService.EXTRA_DNS_BLOCKED)) {
                                        val count = intent.getLongExtra(VeritasVpnService.EXTRA_DNS_BLOCKED, 0L)
                                        if (dnsBlockedBaseline == null) dnsBlockedBaseline = count
                                        dnsBlockedCount = count
                                    }
                                    intent.getStringExtra(VeritasVpnService.EXTRA_SHIELD_BLOCKS)?.let { raw ->
                                        shieldBlocks = runCatching {
                                            ApiClient.gson.fromJson(raw, cloud.veritasvpn.vpn.ShieldBlocks::class.java)
                                        }.getOrNull()
                                    }
                                    if (intent.hasExtra(VeritasVpnService.EXTRA_SHIELD_BANNER)) {
                                        shieldBanner = intent.getStringExtra(VeritasVpnService.EXTRA_SHIELD_BANNER)
                                    }
                                }
                                VeritasVpnService.ACTION_STATS -> {
                                    rxBytes = intent.getLongExtra(VeritasVpnService.EXTRA_RX_BYTES, 0L)
                                    txBytes = intent.getLongExtra(VeritasVpnService.EXTRA_TX_BYTES, 0L)
                                    handshakeMs = intent.getLongExtra(VeritasVpnService.EXTRA_HANDSHAKE_MS, 0L)
                                    if (intent.hasExtra(VeritasVpnService.EXTRA_HANDSHAKE_OK)) {
                                        handshakeOk = intent.getBooleanExtra(VeritasVpnService.EXTRA_HANDSHAKE_OK, false)
                                    }
                                    if (intent.hasExtra(VeritasVpnService.EXTRA_TRANSPORT)) {
                                        transport = intent.getStringExtra(VeritasVpnService.EXTRA_TRANSPORT).orEmpty()
                                    }
                                    if (intent.hasExtra(VeritasVpnService.EXTRA_SIGN_IN_AGAIN)) {
                                        val signInView = SignInAgainSignal.merge(
                                            showing = signInAgain,
                                            awaitingClear = awaitingAuthClear,
                                            broadcast = intent.getBooleanExtra(
                                                VeritasVpnService.EXTRA_SIGN_IN_AGAIN,
                                                false,
                                            ),
                                        )
                                        signInAgain = signInView.showing
                                        awaitingAuthClear = signInView.awaitingClear
                                        if (signInAgain) {
                                            reconnecting = false
                                            if (connected) statusMsg = ControlPlane.SIGN_IN_AGAIN
                                        } else if (statusMsg == ControlPlane.SIGN_IN_AGAIN) {
                                            statusMsg = null
                                        }
                                    }
                                    if (!signInAgain && intent.hasExtra(VeritasVpnService.EXTRA_RECONNECTING)) {
                                        val svcReconnecting = intent.getBooleanExtra(VeritasVpnService.EXTRA_RECONNECTING, false)
                                        reconnecting = svcReconnecting
                                        if (connected) {
                                            val notice = intent.getStringExtra(VeritasVpnService.EXTRA_ERROR)
                                            val stealthDetail = intent.getStringExtra(
                                                VeritasVpnService.EXTRA_STEALTH_DETAIL,
                                            )
                                            statusMsg = StealthDial.statusLine(
                                                svcReconnecting,
                                                handshakeOk,
                                                notice,
                                                stealthDetail,
                                            )
                                            rememberStealthDetail(context, stealthDetail, lastError) { lastError = it }
                                        }
                                    }
                                }
                                VeritasVpnService.ACTION_PEER_CHECK -> {
                                    val needsReconnect = intent.getBooleanExtra("needs_reconnect", false)
                                    if (needsReconnect && userWantsConnected && user != null) {
                                        Log.i("VeritasVPN", "peer check: needs reconnect, starting fresh connection")
                                        currentPeerId = null
                                        VpnSettings.setCurrentPeerId(context, null)
                                        scope.launch {
                                            startConnection(
                                                context, scope,
                                                setStatus = { msg -> statusMsg = msg },
                                                setConnecting = { connecting = it },
                                                isReconnect = true,
                                                onSessionExpired = { handleSessionExpired() },
                                                shouldContinue = { userWantsConnected },
                                            )
                                        }
                                    }
                                }
                                VeritasVpnService.ACTION_RECONNECT_NEEDED -> {
                                    if (userWantsConnected && hadEstablishedSession) {
                                        connected = true
                                        connecting = false
                                        reconnecting = false
                                        statusMsg = null
                                    }
                                }
                            }
                        }
                    }
                    ContextCompat.registerReceiver(
                        context,
                        receiver,
                    IntentFilter().apply {
                        addAction(VeritasVpnService.ACTION_STATE)
                        addAction(VeritasVpnService.ACTION_STATS)
                        addAction(VeritasVpnService.ACTION_SHIELD)
                        addAction(VeritasVpnService.ACTION_RECONNECT_NEEDED)
                        addAction(VeritasVpnService.ACTION_PEER_CHECK)
                    },
                        ContextCompat.RECEIVER_NOT_EXPORTED
                    )
                    onDispose { context.unregisterReceiver(receiver) }
                }

                // The service's previous state broadcast may have occurred
                // while this Activity was closed. Ask it for the durable state
                // after registering the receiver so the dashboard cannot show
                // "Connect now" while Android still shows an active VPN.
                LaunchedEffect(restoringSavedVpnSession) {
                    if (restoringSavedVpnSession) {
                        context.startService(
                            Intent(context, VeritasVpnService::class.java).apply {
                                action = VeritasVpnService.ACTION_QUERY_STATE
                            }
                        )
                    }
                }

                val shieldOpen = shieldOpenVersion
                LaunchedEffect(shieldOpen) {
                    if (shieldOpen <= 0) return@LaunchedEffect
                    showPlans = false
                    showStealthSettings = false
                    showTunnelSettings = false
                    showConnectionSettings = false
                    showConnectionHistory = false
                    showHelp = false
                    showDiagnostics = false
                    showVpnDisclosure = false
                    showShieldSettings = true
                }

                fun requestConnect() {
                    if (connecting || connected || reconnecting) return
                    if (showKillSwitchRequired) return
                    if (!PlanEntitlement.grantsPremium(billingStatus)) {
                        statusMsg = "An active subscription is required. Open Plans to subscribe."
                        return
                    }
                    if (!VpnSettings.vpnDisclosureAccepted(context)) {
                        showVpnDisclosure = true
                        return
                    }
                    // Show the connecting hero before any binder or settings work.
                    // prepare() and the lockdown read both hit system processes and
                    // stall the frame clock if they run on the UI thread.
                    userWantsConnected = true
                    killSwitchPromptShown = false
                    cancelReconnect()
                    connecting = true
                    statusMsg = null
                    scope.launch {
                        // The circle is already on screen. Wait one frame so
                        // the consent dialog cannot cover an undrawn window.
                        withContext(Dispatchers.Main) { withFrameNanos { } }
                        if (!userWantsConnected) return@launch
                        val consentIntent = try {
                            withContext(Dispatchers.IO) { VpnService.prepare(context) }
                        } catch (e: Exception) {
                            withContext(Dispatchers.Main) {
                                if (!userWantsConnected) return@withContext
                                connecting = false
                                userWantsConnected = false
                                statusMsg = cloud.veritasvpn.api.UserFacingError.toUserMessage(e, context)
                            }
                            return@launch
                        }
                        // Consent before the Always-on gate. prepare() is what adds
                        // VeritasVPN to Settings → VPN and shows the system allow
                        // dialog. Checking lockdown first leaves a fresh install
                        // unregistered, so the user cannot turn the switches on.
                        if (consentIntent != null) {
                            withContext(Dispatchers.Main) {
                                if (!userWantsConnected || !connecting) return@withContext
                                awaitingVpnConsent = true
                                vpnPermissionLauncher.launch(consentIntent)
                            }
                            return@launch
                        }
                        val generation = ++killSwitchRecheckGeneration[0]
                        val enabled = awaitLockdown(vpnPrepared = true, generation)
                        if (enabled == null) return@launch
                        withContext(Dispatchers.Main) {
                            if (!userWantsConnected || !connecting) return@withContext
                            applyLockdownPrompt(enabled)
                        }
                    }
                }

                LaunchedEffect(homeDrawn, needsVpnConsent, showOnboardingDisclosure) {
                    // A saved session does not call prepare(). That check is what
                    // raised the system dialog on startup, including over a black
                    // window when the service used to call it. Ask only after the
                    // home frame, and only when establish() was actually refused.
                    if (!homeDrawn || showOnboardingDisclosure || !needsVpnConsent) return@LaunchedEffect
                    if (!userWantsConnected || awaitingVpnConsent) return@LaunchedEffect
                    val consentIntent = withContext(Dispatchers.IO) {
                        runCatching { VpnService.prepare(context) }.getOrNull()
                    }
                    if (!userWantsConnected || awaitingVpnConsent) return@LaunchedEffect
                    needsVpnConsent = false
                    if (consentIntent == null) {
                        startVpnAfterPermissions(lockdownVerified = false)
                        return@LaunchedEffect
                    }
                    awaitingVpnConsent = true
                    vpnPermissionLauncher.launch(consentIntent)
                }

                LaunchedEffect(Unit) { refreshLockdownPauseState() }
                LaunchedEffect(connected, connecting, reconnecting) { refreshLockdownPauseState() }

                val lifecycleOwner = LocalLifecycleOwner.current
                var accountForeground by remember {
                    mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
                }
                DisposableEffect(lifecycleOwner) {
                    val observer = LifecycleEventObserver { _, event ->
                            if (event == Lifecycle.Event.ON_START) accountForeground = true
                            if (event == Lifecycle.Event.ON_STOP) accountForeground = false
                            if (event == Lifecycle.Event.ON_START ||
                                event == Lifecycle.Event.ON_RESUME
                            ) {
                                refreshDisconnectLockdownNote(afterDisconnect = false)
                                // Returning from Android VPN settings (or opening the
                                // app after a widget / tile disconnect) re-reads lockdown
                                // so the paused-internet notice appears or clears.
                                refreshLockdownPauseState(repeat = event == Lifecycle.Event.ON_RESUME)
                            }
                            if (event == Lifecycle.Event.ON_RESUME) {
                            // Some builds publish Always-on and lockdown slightly after
                            // the VPN screen closes. Re-read before leaving the modal up.
                            // Resume must not call VpnService.prepare: that call can
                            // revoke the tunnel or open the system consent screen.
                            // A successful recheck continues the tunnel directly.
                            // requestConnect() would read once more and can raise
                            // the dialog again on a stale off.
                            val waitingForSettings = pendingConnectAfterKillSwitch ||
                                showKillSwitchRequired
                            val preparedNow = connected || connecting || reconnecting ||
                                userWantsConnected || waitingForSettings
                            val generation = if (waitingForSettings) {
                                ++killSwitchRecheckGeneration[0]
                            } else {
                                killSwitchRecheckGeneration[0]
                            }
                            scope.launch {
                                if (waitingForSettings) {
                                    val enabled = awaitLockdown(vpnPrepared = true, generation)
                                    if (enabled != null &&
                                        generation == killSwitchRecheckGeneration[0]
                                    ) {
                                        applyLockdownPrompt(enabled)
                                    }
                                }
                                if (awaitingLockdownRelease) {
                                    var stillBlocking = readLockdownCombined(preparedNow)
                                    var reads = 0
                                    while (stillBlocking && reads < VpnKillSwitch.RECHECK_ATTEMPTS - 1) {
                                        reads += 1
                                        delay(VpnKillSwitch.RECHECK_DELAY_MS)
                                        if (generation != killSwitchRecheckGeneration[0]) return@launch
                                        stillBlocking = readLockdownCombined(preparedNow)
                                    }
                                    if (generation != killSwitchRecheckGeneration[0]) return@launch
                                    if (!stillBlocking) {
                                        awaitingLockdownRelease = false
                                        showReleaseLockdown = false
                                        releaseLockdownError = null
                                    }
                                }
                            }
                            if (user != null) {
                                ensureSessionFresh()
                                refreshBilling()
                            }
                            // Update lockdown status for UI without VpnService.prepare.
                            lockdownEnabled = VpnKillSwitch.isLockdownEnabled(
                                context,
                                vpnPrepared = preparedNow,
                            )
                            if (user != null && ReconnectDecisions.shouldActivityReconnect(
                                    userWantsConnected = userWantsConnected,
                                    connected = connected,
                                    connecting = connecting,
                                    peerGoneAt = VpnSettings.peerGoneAt(context),
                                    reprovisionInProgressAt = VpnSettings.reprovisionInProgressAt(context),
                                    nowMs = System.currentTimeMillis(),
                                    hasSavedSession = VeritasVpnService.hasSavedSession(context),
                                )
                            ) {
                                Log.i("VeritasVPN", "resume: peer gone, service not re-provisioning, reconnecting")
                                currentPeerId = null
                                VpnSettings.setCurrentPeerId(context, null)
                                VpnSettings.clearPeerGoneAt(context)
                                scope.launch {
                                    startConnection(
                                        context, scope,
                                        setStatus = { msg -> statusMsg = msg },
                                        setConnecting = { connecting = it },
                                        isReconnect = true,
                                        onSessionExpired = { handleSessionExpired() },
                                        shouldContinue = { userWantsConnected },
                                    )
                                }
                            }
                        }
                    }
                    lifecycleOwner.lifecycle.addObserver(observer)
                    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
                }

                // Play renewals are recorded server-side. Opening Account is the
                // signal to read them. Keep whatever is already on screen.
                LaunchedEffect(showPlans, user?.accountId) {
                    if (!showPlans || user == null) return@LaunchedEffect
                    refreshBilling(silent = AccountBillingRefresh.silentOnOpen(billingStatus != null))
                }

                // One read a minute, and only while Account is visible and the
                // activity is started. Leaving the screen or stopping the
                // activity cancels this effect, so the delay does not keep running.
                LaunchedEffect(showPlans, accountForeground, user?.accountId) {
                    if (!AccountBillingRefresh.shouldPoll(
                            accountVisible = showPlans,
                            appInForeground = accountForeground,
                            signedIn = user != null,
                        )
                    ) {
                        return@LaunchedEffect
                    }
                    while (isActive) {
                        delay(AccountBillingRefresh.POLL_INTERVAL_MS)
                        if (!isActive) return@LaunchedEffect
                        refreshBilling(silent = true)
                    }
                }

                val splitTunnelDirty = SplitTunnelPolicy.settingsDirty(
                    excludeLan = excludeLan,
                    appliedExcludeLan = appliedExcludeLan,
                    bypassApps = bypassApps,
                    appliedBypassApps = appliedBypassApps,
                    mode = splitMode,
                    appliedMode = appliedSplitMode,
                    includeApps = includeApps,
                    appliedIncludeApps = appliedIncludeApps,
                )
                val stealthDirty = stealthMode != appliedStealthMode

                LaunchedEffect(statusMsg) {
                    val message = statusMsg
                    if (!isRecordableError(message)) return@LaunchedEffect
                    val safe = sanitizeError(message)
                    if (safe == "none" || safe == lastError) return@LaunchedEffect
                    lastError = safe
                    VpnSettings.setLastError(context, safe)
                }

                LaunchedEffect(Unit) {
                    withFrameNanos { }
                    homeDrawn = true
                }

                // On cold start, check if onboarding is needed for a logged-in user.
                LaunchedEffect(user) {
                    if (user != null) {
                        val disclosureAccepted = VpnSettings.vpnDisclosureAccepted(context)
                        val onboardingDone = VpnSettings.onboardingVpnDone(context)
                        if (OnboardingGate.shouldStart(disclosureAccepted, onboardingDone)) {
                            showOnboardingDisclosure = true
                            onboardingStep = OnboardingGate.Step.SHOW_DISCLOSURE
                        }
                    }
                }

                // Query trial offers when plans screen is shown (Play billing only)
                LaunchedEffect(showPlans, user?.accountId) {
                    if (!showPlans || !BuildConfig.PLAY_BILLING || user == null) return@LaunchedEffect
                    val planIds = listOf("premium_monthly", "premium_annual")
                    storeBilling.queryTrialOffers(planIds, object : StoreBillingCallbacks {
                        override fun onTrialOffers(offers: Map<String, cloud.veritasvpn.billing.TrialOffer>) {
                            trialOffers = offers
                        }

                        override fun onPlanPrices(prices: Map<String, PlayPlanPrice>) {
                            planPrices = prices
                        }
                    })
                }

                fun finishAuthentication() {
                    val fromReauth = reauthenticate
                    reauthenticate = false
                    val cleared = SignInAgainSignal.afterLocalSignIn()
                    signInAgain = cleared.showing
                    awaitingAuthClear = cleared.awaitingClear
                    if (statusMsg == ControlPlane.SIGN_IN_AGAIN) statusMsg = null
                    if (!fromReauth) {
                        billingStatus = null
                        billingSettled = false
                        billingRefreshing = false
                        cancellationInProgress = false
                    }
                    user = authRepo.getStoredUser()
                    if (connected || hadEstablishedSession || restoringSavedVpnSession) {
                        context.startService(
                            Intent(context, VeritasVpnService::class.java).apply {
                                action = VeritasVpnService.ACTION_AUTH_RESTORED
                            }
                        )
                    }
                    val disclosureAccepted = VpnSettings.vpnDisclosureAccepted(context)
                    val onboardingDone = VpnSettings.onboardingVpnDone(context)
                    if (OnboardingGate.shouldStart(disclosureAccepted, onboardingDone)) {
                        showOnboardingDisclosure = true
                        onboardingStep = OnboardingGate.Step.SHOW_DISCLOSURE
                    }
                }

                if (user == null || reauthenticate) {
                    AuthScreen(
                        onAuthenticated = { finishAuthentication() },
                        onCancel = if (user != null) {
                            { reauthenticate = false }
                        } else {
                            null
                        },
                    )
                } else if (!BuildConfig.PLAY_BILLING && checkoutUrl != null) {
                    ExternalCheckout(
                        checkoutUrl = checkoutUrl!!,
                        onClose = { checkoutUrl = null; refreshBilling() },
                        onRefreshPlan = { refreshBilling() }
                    )
                } else if (showOnboardingDisclosure) {
                    // Drive the onboarding flow with LaunchedEffect to avoid side effects in composable body.
                    LaunchedEffect(onboardingStep) {
                        when (onboardingStep) {
                            OnboardingGate.Step.SHOW_DISCLOSURE -> {
                                // Stay on disclosure screen, wait for user action.
                            }
                            OnboardingGate.Step.SHOW_SYSTEM_DIALOG -> {
                                // Restoring this step must not raise the system
                                // dialog over a blank window. The disclosure
                                // accept path asks, after that screen is drawn.
                                onboardingStep = OnboardingGate.Step.SHOW_DISCLOSURE
                            }
                            OnboardingGate.Step.DONE, OnboardingGate.Step.SKIP -> {
                                // Should not reach here, but handle gracefully.
                                VpnSettings.setOnboardingVpnDone(context, true)
                                showOnboardingDisclosure = false
                            }
                        }
                    }

                    // Render the disclosure screen if needed.
                    if (onboardingStep == OnboardingGate.Step.SHOW_DISCLOSURE ||
                        onboardingStep == OnboardingGate.Step.SHOW_SYSTEM_DIALOG
                    ) {
                        VpnDisclosureScreen(
                            onAccept = {
                                VpnSettings.setVpnDisclosureAccepted(context, true)
                                scope.launch {
                                    withContext(Dispatchers.Main) { withFrameNanos { } }
                                    val consentIntent = try {
                                        withContext(Dispatchers.IO) { VpnService.prepare(context) }
                                    } catch (e: Exception) {
                                        null
                                    }
                                    withContext(Dispatchers.Main) {
                                        if (consentIntent == null) {
                                            VpnSettings.setOnboardingVpnDone(context, true)
                                            showOnboardingDisclosure = false
                                        } else {
                                            onboardingStep = OnboardingGate.Step.SHOW_SYSTEM_DIALOG
                                            onboardingConsentIntent = consentIntent
                                            awaitingVpnConsent = true
                                            vpnPermissionLauncher.launch(consentIntent)
                                        }
                                    }
                                }
                            },
                            onDecline = {
                                // Decline: mark onboarding as done, don't set disclosure accepted.
                                // User can still connect later via the circle (will show disclosure again).
                                VpnSettings.setOnboardingVpnDone(context, true)
                                showOnboardingDisclosure = false
                            },
                            onOpenPrivacy = {
                                if (!SupportLinks.openHttps(context, SupportLinks.PRIVACY)) {
                                    statusMsg = "Could not open the privacy policy."
                                }
                            },
                            title = context.getString(R.string.onboarding_disclosure_title),
                        )
                    }
                } else if (showVpnDisclosure) {
                    VpnDisclosureScreen(
                        onAccept = {
                            VpnSettings.setVpnDisclosureAccepted(context, true)
                            showVpnDisclosure = false
                            requestConnect()
                        },
                        onDecline = { showVpnDisclosure = false },
                        onOpenPrivacy = {
                            if (!SupportLinks.openHttps(context, SupportLinks.PRIVACY)) {
                                statusMsg = "Could not open the privacy policy."
                            }
                        },
                    )
                } else if (showShieldSettings) {
                    ShieldSettingsScreen(
                        policy = shieldPolicy,
                        noticePrefs = shieldNoticePrefs,
                        rows = cloud.veritasvpn.vpn.shieldCategoryRows(shieldPolicy, shieldBlocks),
                        isPremium = PlanEntitlement.grantsPremium(billingStatus),
                        connected = connected,
                        error = shieldError,
                        onNoticePrefsChange = { next ->
                            shieldNoticePrefs = next
                            VpnSettings.setShieldNoticePrefs(context, next)
                        },
                        shieldMode = shieldControl.mode(System.currentTimeMillis() + shieldPauseRetryTick * 0L),
                        pausedUntilEpochMs = shieldControl.pausedUntilEpochMs,
                        onMasterChange = { on ->
                            applyShieldControlChange(userInitiated = true) { st, now -> cloud.veritasvpn.vpn.ShieldControl.setMaster(st, on, now) }
                        },
                        onPause = {
                            applyShieldControlChange(userInitiated = true) { st, now -> cloud.veritasvpn.vpn.ShieldControl.pause(st, now) }
                        },
                        onResume = {
                            applyShieldControlChange(userInitiated = true) { st, now -> cloud.veritasvpn.vpn.ShieldControl.resume(st, now) }
                        },
                        onPolicyChange = { next ->
                            applyShieldControlChange(userInitiated = true) { st, now -> cloud.veritasvpn.vpn.ShieldControl.setCategories(st, next, now) }
                        },
                        onUpgrade = {
                            showShieldSettings = false
                            showPlans = true
                        },
                        onBack = { showShieldSettings = false },
                        authRepository = authRepo,
                    )
                } else if (showStealthSettings) {
                    StealthSettingsScreen(
                        stealthMode = stealthMode,
                        showReconnectBanner = connected && stealthDirty,
                        onStealthModeChange = {
                            stealthMode = it
                            VpnSettings.setStealthMode(context, it)
                        },
                        onBack = { showStealthSettings = false }
                    )
                } else if (showConnectionSettings) {
                    ConnectionSettingsScreen(
                        onBack = { showConnectionSettings = false },
                    )
                } else if (showConnectionHistory) {
                    ConnectionHistoryScreen(
                        onBack = { showConnectionHistory = false },
                    )
                } else if (showTunnelSettings) {
                    TunnelSettingsScreen(
                        excludeLan = excludeLan,
                        bypassApps = bypassApps,
                        showReconnectBanner = connected && splitTunnelDirty,
                        onExcludeLanChange = {
                            excludeLan = it
                            VpnSettings.setExcludeLan(context, it)
                        },
                        onBypassAppsChange = {
                            bypassApps = it
                            VpnSettings.setBypassApps(context, it)
                        },
                        onBack = { showTunnelSettings = false },
                        splitMode = splitMode,
                        includeApps = includeApps,
                        onSplitModeChange = {
                            splitMode = it
                            VpnSettings.setSplitTunnelMode(context, it)
                        },
                        onIncludeAppsChange = {
                            includeApps = it
                            VpnSettings.setIncludeApps(context, it)
                        },
                        // lockdownPauseState is re-read on ON_START / ON_RESUME,
                        // so returning from Android VPN settings updates the
                        // Split tunnel LAN lockdown notice right away.
                        lockdownActive = lockdownPauseState ==
                            cloud.veritasvpn.vpn.LockdownDisconnect.State.ON,
                    )
                } else if (showDiagnostics) {
                    DiagnosticsScreen(
                        connected = connected,
                        connecting = connecting,
                        handshakeEpochMs = handshakeMs,
                        transport = transport,
                        lastError = lastError,
                        onBack = { showDiagnostics = false },
                    )
                } else if (showHelp) {
                    HelpScreen(
                        shareDiagnostics = shareDiagnostics,
                        onShareDiagnosticsChange = { enabled ->
                            shareDiagnostics = enabled
                            VpnSettings.setShareDiagnostics(context, enabled)
                        },
                        connected = connected,
                        connecting = connecting,
                        handshakeEpochMs = handshakeMs,
                        transport = transport,
                        lastError = lastError,
                        onOpenDiagnostics = { showDiagnostics = true },
                        onBack = { showHelp = false },
                    )
                } else if (showPlans) {
                    AccountScreen(
                        email = user?.email,
                        accountId = user?.accountId.orEmpty(),
                        billingStatus = billingStatus,
                        refreshing = billingRefreshing,
                        cancelling = cancellationInProgress,
                        checkoutMethod = checkoutMethod,
                        paymentState = billingStatus?.paymentState.orEmpty(),
                        paymentMessage = billingStatus?.paymentMessage,
                        error = billingError,
                        purchaseHistoryFailed = purchaseHistoryFailed,
                        playBilling = BuildConfig.PLAY_BILLING,
                        playPurchasePending = playPurchasePending,
                        deletingAccount = deletingAccount,
                        deleteError = deleteAccountError,
                        trialOffers = trialOffers,
                        planPrices = planPrices,
                        onBack = { showPlans = false },
                        onRefresh = { refreshBilling() },
                        onPurchase = { plan -> startStorePurchase(plan) },
                        onCancel = { cancelSubscription() },
                        onManageSubscription = {
                            val activity = context as? Activity ?: return@AccountScreen
                            storeBilling.manageSubscription(activity, billingStatus?.planId)
                        },
                        onDeleteAccount = { password, turnstileToken ->
                            if (deletingAccount) return@AccountScreen
                            deletingAccount = true
                            deleteAccountError = null
                            scope.launch {
                                try {
                                    withContext(Dispatchers.IO) {
                                        authRepo.deleteAccount(password, turnstileToken)
                                    }
                                    userWantsConnected = false
                                    hadEstablishedSession = false
                                    cancelReconnect()
                                    disconnectVpnService()
                                    clearBillingCache(context)
                                    VpnSettings.setCurrentPeerId(context, null)
                                    VpnSettings.setLastError(context, "")
                                    lastError = ""
                                    deletingAccount = false
                                    deleteAccountError = null
                                    clearLocalSessionUi()
                                    noteIntentionalDisconnect()
                                } catch (e: Exception) {
                                    deletingAccount = false
                                    deleteAccountError = cloud.veritasvpn.api.UserFacingError.toUserMessage(e, context)
                                }
                            }
                        }
                    )
                } else {
                    DashboardScreen(
                        connected = connected,
                        connecting = connecting,
                        onConnect = { requestConnect() },
                        onDisconnect = {
                            if (cloud.veritasvpn.vpn.LockdownDisconnect.confirmBeforeDisconnect(
                                    connected = connected || reconnecting,
                                    state = lockdownPauseState,
                                )
                            ) {
                                // Ask first: disconnecting under lockdown pauses internet.
                                showLockdownDisconnectConfirm = true
                            } else CircleDisconnect.run(lockdownEnabled) {
                                userWantsConnected = false
                                hadEstablishedSession = false
                                cancelReconnect()
                                signInAgain = false
                                awaitingAuthClear = false
                                reauthenticate = false
                                statusMsg = null
                                val disconnectedPeerId = peerIdForDisconnect()
                                disconnectVpnService()
                                deletePeerBestEffort(disconnectedPeerId)
                                noteIntentionalDisconnect()
                            }
                        },
                        onSignIn = { reauthenticate = true },
                        onSignOut = { performLocalSignOut() },
                        onSignOutEverywhere = {
                            val accessToken = authRepo.getAccessToken()?.takeIf { it.isNotBlank() }
                            if (accessToken != null) {
                                scope.launch(Dispatchers.IO) {
                                    try {
                                        ApiClient.post("/api/v1/auth/logout-all", emptyMap<String, Any>(), accessToken).close()
                                    } catch (_: Exception) {
                                    }
                                }
                            }
                            userWantsConnected = false
                            hadEstablishedSession = false
                            cancelReconnect()
                            deletePeerBestEffort(peerIdForDisconnect())
                            disconnectVpnService()
                            // The local app exits immediately even if the remote session
                            // revocation is delayed by the network transition.
                            clearLocalSessionUi()
                            noteIntentionalDisconnect()
                        },
                        onPlans = { showPlans = true },
                        onStealthSettings = { showStealthSettings = true },
                        onShieldSettings = { showShieldSettings = true },
                        onTunnelSettings = { showTunnelSettings = true },
                        onConnectionSettings = { showConnectionSettings = true },
                        onConnectionHistory = { showConnectionHistory = true },
                        onHelp = { showHelp = true },
                        onOpenKillSwitchSettings = {
                            val opened = runCatching {
                                context.startActivity(VpnKillSwitch.systemVpnSettingsIntent())
                            }.isSuccess
                            if (!opened) {
                                statusMsg = "Could not open Android VPN settings. Enable Always-on VPN and Block connections without VPN for VeritasVPN in system settings."
                            }
                        },
                        showKillSwitchRequired = showKillSwitchRequired,
                        onDismissKillSwitchRequired = {
                            clearKillSwitchPrompt()
                            userWantsConnected = false
                            connecting = false
                            reconnecting = false
                        },
                        isPremium = PlanEntitlement.grantsPremium(billingStatus),
                        billingReady = PlanEntitlement.homeBillingReady(billingStatus, billingSettled),
                        statusMsg = statusMsg,
                        rxBytes = rxBytes,
                        txBytes = txBytes,
                        handshakeMs = handshakeMs,
                        dnsBlockedCount = dnsBlockedCount,
                        dnsBlockedBaseline = dnsBlockedBaseline,
                        shieldRows = if (PlanEntitlement.grantsPremium(billingStatus)) {
                            cloud.veritasvpn.vpn.shieldCategoryRows(shieldPolicy, shieldBlocks)
                        } else {
                            emptyList()
                        },
                        shieldBanner = shieldBanner,
                        dnsGateway = dnsGateway,
                        transport = transport,
                        reconnecting = reconnecting,
                        handshakeOk = handshakeOk,
                        lockdownEnabled = lockdownEnabled,
                        signInAgain = signInAgain,
                        blockedNetwork = blockedStep,
                        onDismissBlockedNetwork = { blockedDismissed = true },
                        onSwitchToStealth = {
                            val next = StealthApply.modeAfter(stealthMode, userTappedSwitch = true)
                            VpnSettings.setStealthMode(context, next)
                            stealthMode = next
                            appliedStealthMode = next
                            blockedAttemptStartedMs = System.currentTimeMillis()
                            blockedClock = BlockedNetworkNotice.Clock()
                            blockedDismissed = false
                            context.startService(
                                Intent(context, VeritasVpnService::class.java).apply {
                                    action = VeritasVpnService.ACTION_APPLY_STEALTH
                                },
                            )
                        },
                        showLockdownPaused = cloud.veritasvpn.vpn.LockdownDisconnect.showPausedNotice(
                            connected = connected,
                            connecting = connecting,
                            reconnecting = reconnecting,
                            signedIn = user != null,
                            state = lockdownPauseState,
                        ),
                        onOpenLockdownVpnSettings = {
                            val opened = runCatching {
                                context.startActivity(VpnKillSwitch.systemVpnSettingsIntent())
                            }.isSuccess
                            lockdownPausedSettingsError = if (opened) null else {
                                context.getString(R.string.lockdown_paused_settings_failed)
                            }
                        },
                        lockdownSettingsError = lockdownPausedSettingsError,
                        splitTunnelActive = (splitMode == cloud.veritasvpn.vpn.SplitTunnelMode.EXCLUDE && bypassApps.isNotEmpty()) ||
                            (splitMode == cloud.veritasvpn.vpn.SplitTunnelMode.INCLUDE && includeApps.isNotEmpty()),
                        onUseMobileData = {
                            val opened = runCatching {
                                context.startActivity(MobileDataSettings.intent(Build.VERSION.SDK_INT))
                            }.isSuccess
                            if (!opened) {
                                runCatching {
                                    context.startActivity(
                                        Intent(android.provider.Settings.ACTION_WIRELESS_SETTINGS)
                                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                                    )
                                }
                            }
                        },
                    )
                }
                if (showLockdownDisconnectConfirm) {
                    cloud.veritasvpn.ui.LockdownDisconnectDialog(
                        onDisconnectAnyway = {
                            showLockdownDisconnectConfirm = false
                            if (connected || reconnecting) {
                                CircleDisconnect.run(lockdownEnabled) {
                                    userWantsConnected = false
                                    hadEstablishedSession = false
                                    cancelReconnect()
                                    signInAgain = false
                                    awaitingAuthClear = false
                                    reauthenticate = false
                                    statusMsg = null
                                    val disconnectedPeerId = peerIdForDisconnect()
                                    disconnectVpnService()
                                    deletePeerBestEffort(disconnectedPeerId)
                                    noteIntentionalDisconnect()
                                }
                            }
                        },
                        onOpenVpnSettings = {
                            showLockdownDisconnectConfirm = false
                            runCatching {
                                context.startActivity(VpnKillSwitch.systemVpnSettingsIntent())
                            }
                        },
                        onCancel = { showLockdownDisconnectConfirm = false },
                    )
                }
                if (showReleaseLockdown) {
                    ReleaseLockdownDialog(
                        onOpenSystemVpnSettings = {
                            val opened = runCatching {
                                context.startActivity(VpnKillSwitch.systemVpnSettingsIntent())
                            }.isSuccess
                            releaseLockdownError = if (opened) {
                                null
                            } else {
                                "Could not open Android VPN settings. Turn off Always-on VPN and Block connections without VPN for VeritasVPN in system settings."
                            }
                        },
                        onDismiss = {
                            showReleaseLockdown = false
                            awaitingLockdownRelease = false
                            releaseLockdownError = null
                        },
                        settingsError = releaseLockdownError,
                    )
                }
            }
        }
    }

    /**
     * Master switch, pause, resume and category changes on the Shield screen.
     * The new state is saved first. A user change that the connected peer rejects
     * is rolled back with a plain message. When the peer cannot be reached, the
     * change stays saved, is marked to sync later, and a plain message says so.
     */
    private var currentPeerId: String? = null
    private var connectJob: Job? = null

    private fun peerIdForDisconnect(): String? {
        val id = currentPeerId ?: VpnSettings.currentPeerId(this)
        currentPeerId = null
        VpnSettings.setCurrentPeerId(this, null)
        return id
    }

    /**
     * Peer create for a circle-tap reconnect. Lockdown keeps the interface up
     * after disconnect, and the normal client is blackholed. That path uses
     * the protected system-default client. With the interface closed the
     * normal client is used, including its token refresh.
     */
    private suspend fun createPeer(
        context: Context,
        keyPair: KeyPair,
        deviceId: String,
    ): PeerResponse {
        val body = mapOf<String, Any>(
            "public_key" to keyPair.publicKey.toBase64(),
            "device_id" to deviceId,
        ) + WireGuardSession.deviceMetadata(context) + VpnSettings.shieldPolicy(context).wireBody()
        val protected = VeritasVpnService.provisioningClient()
        val route = ProvisionRoute.choose(
            interfaceHeld = VeritasVpnService.interfaceHeld(),
            protectedAvailable = protected != null,
        )
        DiagnosticLog.record("provision route=${ProvisionRoute.logName(route)}")
        ConnectTiming.mark("client")
        return when (route) {
            ProvisionRoute.Route.NORMAL ->
                AuthenticatedApi.execute(authRepo, { token ->
                    ApiClient.post("/api/v1/wg/peers", body, token)
                }, ::parseCreatedPeer)
            ProvisionRoute.Route.PROTECTED ->
                postPeerOutsideTunnel(body, requireNotNull(protected))
            ProvisionRoute.Route.BLOCKED ->
                throw java.net.ConnectException("api")
        }
    }

    private suspend fun postPeerOutsideTunnel(
        body: Map<String, Any>,
        client: okhttp3.OkHttpClient,
    ): PeerResponse {
        val access = authRepo.accessForControl(client, tunnelHealthy = false)
        val token = when (access) {
            is ControlAccess.Ready -> access.token
            is ControlAccess.SignedOut -> throw SessionExpiredException()
            is ControlAccess.Unavailable -> throw java.net.ConnectException("api")
        }
        var response = ApiClient.post("/api/v1/wg/peers", body, token, httpClient = client)
        if (response.code == 401) {
            response.close()
            when (authRepo.refreshForControl(client, force = true)) {
                ControlRefresh.SignedOut -> throw SessionExpiredException()
                ControlRefresh.Unavailable -> throw java.net.ConnectException("api")
                ControlRefresh.Refreshed -> {
                    val refreshed = authRepo.getAccessToken()?.takeIf { it.isNotBlank() }
                        ?: throw SessionExpiredException()
                    response = ApiClient.post(
                        "/api/v1/wg/peers",
                        body,
                        refreshed,
                        httpClient = client,
                    )
                }
            }
        }
        return response.use(::parseCreatedPeer)
    }

    private fun parseCreatedPeer(res: okhttp3.Response): PeerResponse {
        if (!res.isSuccessful) {
            val err = ApiClient.parse<PeerResponse>(res)?.error
            throw PeerError(err ?: "Failed to create peer")
        }
        return ApiClient.parse<PeerResponse>(res)
            ?: throw PeerError("Invalid VPN server response")
    }

    private fun startConnection(
        context: Context,
        scope: CoroutineScope,
        setStatus: (String) -> Unit,
        setConnecting: (Boolean) -> Unit,
        isReconnect: Boolean = false,
        onFailure: (() -> Unit)? = null,
        onSessionExpired: (() -> Unit)? = null,
        onDnsGateway: ((String) -> Unit)? = null,
        shouldContinue: () -> Boolean = { true },
    ) {
        if (currentPeerId != null) return
        if (isReconnect && ReprovisionFlight.blocksActivity(
                VpnSettings.reprovisionInProgressAt(context),
                System.currentTimeMillis(),
            )
        ) {
            Log.i("VeritasVPN", PeerCheckLog.reprovision("skipped", 0))
            VpnSettings.noteReprovision(context, "skipped", 0)
            return
        }
        setStatus(if (isReconnect) "Reconnecting…" else "Connecting...")
        // Key generation, the peer request, and config assembly stay off the
        // UI thread. Compose only hears the small state hop afterwards, so the
        // hero clock is not paused or restarted by this work.
        connectJob?.cancel()
        connectJob = scope.launch(Dispatchers.IO) {
            val flight = if (isReconnect) {
                ReprovisionFlight.tryClaim(
                    persistedAtMs = VpnSettings.reprovisionInProgressAt(context),
                    nowMs = System.currentTimeMillis(),
                    replaceWaiting = false,
                ) { claimedAt ->
                    VpnSettings.setReprovisionInProgressAt(context, claimedAt)
                }
            } else {
                null
            }
            if (isReconnect && flight == null) {
                Log.i("VeritasVPN", PeerCheckLog.reprovision("skipped", 0))
                VpnSettings.noteReprovision(context, "skipped", 0)
                return@launch
            }
            try {
                ConnectTiming.arm(System.currentTimeMillis())
                // The server upserts by (account_id, device_id). While the
                // interface is held, the earlier delete is on a socket lockdown
                // will not answer, and waiting for it is the multi-second gap.
                // Cancelling it also stops a late delete of the peer we create.
                if (ConnectTiming.shouldWaitForCleanup(VeritasVpnService.interfaceHeld())) {
                    peerCleanupJob?.join()
                    ConnectTiming.mark("waitcleanup")
                } else {
                    peerCleanupJob?.cancel()
                    peerCleanupJob = null
                    // The delete may still be on the cached client. Drop it so
                    // the peer POST opens a new socket instead of inheriting
                    // that read.
                    VeritasVpnService.retireProvisioningClient()
                    ConnectTiming.mark("skipcleanup")
                }
                if (!shouldContinue()) return@launch
                val keyPair = KeyPair()
                val deviceId = VpnSettings.deviceId(context)
                val peer = createPeer(context, keyPair, deviceId)
                ConnectTiming.mark("provision")
                if (!shouldContinue()) return@launch
                val config = WireGuardSession.buildConfig(context, peer, keyPair)
                val intent = Intent(context, VeritasVpnService::class.java).apply {
                    action = VeritasVpnService.ACTION_CONNECT
                    putExtra(VeritasVpnService.EXTRA_CONFIG, config)
                    putExtra(
                        VeritasVpnService.EXTRA_ENDPOINT_LAN,
                        peer.serverEndpointLan?.trim().orEmpty()
                    )
                    putExtra(
                        VeritasVpnService.EXTRA_ENDPOINT_WAN,
                        peer.serverEndpointWan?.trim().orEmpty()
                    )
                    putExtra(
                        VeritasVpnService.EXTRA_STEALTH_ENDPOINT,
                        peer.stealthEndpoint?.trim().orEmpty()
                    )
                    putExtra(
                        VeritasVpnService.EXTRA_STEALTH_PREFIX,
                        peer.stealthPathPrefix?.trim().orEmpty()
                    )
                    putExtra(
                        VeritasVpnService.EXTRA_STEALTH_MODE,
                        VpnSettings.stealthMode(context).stored()
                    )
                    putExtra(
                        VeritasVpnService.EXTRA_STEALTH_AVAILABLE,
                        peer.stealthAvailable
                    )
                }
                withContext(Dispatchers.Main) {
                    if (!shouldContinue()) return@withContext
                    currentPeerId = peer.peerId
                    VpnSettings.setCurrentPeerId(context, peer.peerId)
                    // The new peer was created with the stored Shield policy.
                    cloud.veritasvpn.vpn.ShieldControlStore.setSyncPending(context, false)
                    peer.dnsServer?.trim()?.takeIf { it.isNotEmpty() }?.let { onDnsGateway?.invoke(it) }
                    context.startForegroundService(intent)
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                ConnectTiming.finish()
                withContext(Dispatchers.Main) {
                    if (e is SessionExpiredException) {
                        onSessionExpired?.invoke()
                        return@withContext
                    }
                    setConnecting(false)
                    setStatus(cloud.veritasvpn.api.UserFacingError.toUserMessage(e, context))
                    onFailure?.invoke()
                }
            } finally {
                if (flight != null) {
                    ReprovisionFlight.release(flight) {
                        VpnSettings.clearReprovisionInProgressAt(context)
                    }
                }
            }
        }
    }

    private fun rememberStealthDetail(
        context: Context,
        detail: String?,
        current: String,
        assign: (String) -> Unit,
    ) {
        val safe = StealthDial.publish(detail) ?: return
        if (safe == current) return
        assign(safe)
        VpnSettings.setLastError(context, safe)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra(VeritasVpnService.EXTRA_OPEN_SHIELD, false)) {
            shieldOpenVersion += 1
        }
        handleBillingReturn(intent)
    }
}

class PeerError(override val userMessage: String) : Exception(userMessage), cloud.veritasvpn.api.UserVisibleError
