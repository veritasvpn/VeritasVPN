import { useState, useEffect, FormEvent, useCallback, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { fetch as nativeFetch } from "./apiFetch";
import {
  getStoredToken,
  getStoredUser,
  initializeSecureAuth,
  signIn as doSignIn,
  signUp as doSignUp,
  signInWithAccountId as doSignInAccountId,
  registerAnonymous as doRegisterAnonymous,
  signOut as doSignOut,
  deleteAccount as doDeleteAccount,
  resetPassword,
  resendVerification,
  validateSignupPassword,
  passwordStrengthScore,
  VerificationRequiredError,
  AccountAlreadyExistsError,
  isTurnstileRequiredError,
  User,
  validateSessionOnResume,
} from "./auth";
import { fetchWithAuth, SessionExpiredError, SESSION_EXPIRED_EVENT, type AuthFetchOptions } from "./session";
import {
  readCachedBillingStatus,
  writeCachedBillingStatus,
  clearCachedBillingStatus,
  getEarlyRenewalState,
  hasPendingBitcoinConfirmation,
  BillingStatus,
  type PurchaseHistoryItem,
} from "./billing";
import { AUTH_API } from "./config";
import { classifyPeerCheck, connectWatchdogAction, displayStatus, keepsReconnectingView, peerGoneAction, peerGoneLatchHeld, recoveryRetryAction, sessionLooksConnected, tunnelAddress, underlayNoticeKeepsSession } from "./reconnectPolicy";
import { platformCapabilities, type PlatformCapabilities } from "./platform";
import { obtainTurnstileToken, prewarmTurnstile } from "./turnstile";
import {
  advanceBlocked,
  BLOCKED_MESSAGE,
  OTHER_NETWORK,
  initialBlockedClock,
  handshakeSucceeded,
  type BlockedClock,
} from "./blockedNetwork";
import { SettingsDrawer, ShieldSettingsScreen, StealthSettingsScreen, TunnelSettingsScreen, type StealthChoice } from "./SettingsDrawer";
import { modeAfterStealthTap, transportsForChoice } from "./stealthChoice";
import { HelpSupport } from "./HelpSupport";
import { ConnectionHistoryScreen } from "./ConnectionHistoryScreen";
import {
  clearHistory,
  closeOpenSessionOnStartup,
  connectionHistoryCopy,
  emptyHistoryStore,
  endHistorySession,
  normalizeMode,
  startHistorySession,
  touchOpenSession,
  type ConnectionHistoryStore,
} from "./connectionHistory";
import { DataUsageCard } from "./DataUsageCard";
import {
  dataUsageCopy,
  emptyUsageStore,
  localDayKey,
  localMonthKey,
  recordUsageSample,
  rolloverUsageStore,
  type DataUsageStore,
  type SampleBaseline,
} from "./dataUsage";
import { TrustedWifiScreen } from "./TrustedWifiScreen";
import {
  clearTrustedList,
  decideWifiReminder,
  emptyTrustedWifiStore,
  ensureWifiSalt,
  removeTrustedHash,
  trustSsid,
  trustedWifiCopy,
  type TrustedWifiStore,
} from "./trustedWifi";
import { choosePublicEndpoint, isRecordableError, readStoredLastError, sanitizeError, writeStoredLastError } from "./support";
import {
  applyShieldControl,
  pauseShield,
  readShieldControl,
  reconcileShieldExpiry,
  resumeShield,
  setCategories,
  setMaster,
  setShieldSyncPending,
  shieldFlagsForConnect,
  shieldMode,
  writeShieldControl,
  type ShieldControlState,
  type ShieldTransition,
} from "./shieldControl";
import { shieldControlCopy } from "./shieldControlCopy";
import { readShieldFlags, readShieldNoticePrefs, shieldRequest, writeShieldNoticePrefs, type ShieldFlags } from "./shield";
import { planShieldNotices, readBlocks, readNotices, shieldCategoryRows, type ShieldBlocks } from "./shieldNotices";
import { listenForShieldNotification, sendShieldNotification } from "./shieldNotify";
import { HeroConnectControl, SERVICE_CARD_ID, type HeroPhase } from "./HeroConnect";
import {
  projectLatLng,
  PARAGUAY_NODE,
  WORLD_MAP_HEIGHT,
  WORLD_MAP_WIDTH,
} from "./connectionMap";
import { statusAfterDisconnectFailure } from "./disconnectStatus";
import { readApiJson, safeErrorText, toUserMessage } from "./errorMapper";
import { billingErrorMessage, paymentStateSentence, readBillingJson } from "./billingErrors";
import { billingDateLocale, bt, formatExtendBlockReason, getBillingLang, subscribeBillingLang } from "./billingCopy";
import {
  hasStablecoinChoice,
  isAllowedStablecoinCheckoutUrl,
  paymentChoicesFromMethods,
  paymentReviewCopyKey,
  resolvePaymentChoice,
  statusPollDelayMs,
  subscribeFieldsForChoice,
  type PaymentChoice,
  type PaymentMethods,
} from "./stablecoinCheckout";
import { formatConnectError } from "./connectError";
import {
  ADOPT_POLL_MS,
  adoptedTransport,
  canAskService,
  reconcileServiceSession,
  releaseBeforeConnect,
  sessionEndedMessage,
  shouldAdoptSession,
  statusAfterRestore,
  type AttachedSession,
} from "./serviceSession";
import {
  RESTART_BUSY,
  RESTORE_BUSY,
  SERVICE_POLL_MS,
  advanceServiceHealth,
  followupFor,
  initialHealthTrack,
  parseServiceReading,
  connectTapLineFor,
  pinServiceHealth,
  serviceAttentionClass,
  serviceHeldFromProtected,
  trayToggleAction,
  unavailableTunnelMessage,
  type ServiceCard,
} from "./serviceHealth";
import veritasMark from "./assets/veritas-mark.png";
import veritasLogo from "./assets/veritas-logo.png";
import "./App.css";

type AuthMode = "signin" | "signup";
type AuthMethod = "email" | "accountId";
type TunnelMode = "wireguard" | "";

/** Production BTCPay checkout hosts (mainnet). Reject anything else. */
const ALLOWED_BTCPAY_CHECKOUT_PREFIXES = [
  "https://btcpay-mainnet.veritasvpn.cloud/",
] as const;

function isAllowedBtcpayCheckoutUrl(url: string | undefined): boolean {
  if (!url) return false;
  return ALLOWED_BTCPAY_CHECKOUT_PREFIXES.some((prefix) => url.startsWith(prefix));
}

interface StaleKillSwitchStatus {
  blocked: boolean;
  cleared: boolean;
}

interface ConnectResult {
  success: boolean;
  message: string;
  mode: string;
  peer_id: string;
}

interface KeyPair {
  private_key: string;
  public_key: string;
}

interface PeerResponse {
  peer_id: string;
  server_public_key: string;
  server_endpoint: string;
  server_endpoint_lan?: string;
  server_endpoint_wan?: string;
  stealth_endpoint?: string;
  stealth_available?: boolean;
  stealth_path_prefix?: string;
  assigned_ip: string;
  dns_server: string;
  preshared_key?: string;
  allowed_ips?: string[];
  client_allowed_ips?: string[];
  error?: string;
}

const CONNECT_TIMEOUT_MS = 25_000;
/** Covers one password prompt plus handshake and egress checks. */
const CONNECT_WATCHDOG_MS = 90_000;
const RECOVERY_REQUEST_MS = 10_000;
const STATS_POLL_MS = 1_500;
const PEERS_POLL_MS = 5_000;
const HANDSHAKE_HEALTHY_SEC = 180;
const RECONNECT_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000];
const LS_EXCLUDE_LAN = "veritas_exclude_lan";
const LS_STEALTH = "veritas_stealth_mode";
const LS_DEVICE_ID = "veritas_device_id";

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(LS_DEVICE_ID)?.trim();
    if (existing) return existing;
    const created =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(LS_DEVICE_ID, created);
    return created;
  } catch {
    // localStorage unavailable: still send a UUID-shaped id for this process so the
    // server does not mint a fresh anon-* peer on every connect attempt.
    return typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** Practical AllowedIPs covering the public internet while excluding RFC1918. */
const EXCLUDE_LAN_ALLOWED_IPS = [
  "0.0.0.0/5",
  "8.0.0.0/7",
  "11.0.0.0/8",
  "12.0.0.0/6",
  "16.0.0.0/4",
  "32.0.0.0/3",
  "64.0.0.0/2",
  "128.0.0.0/3",
  "160.0.0.0/5",
  "168.0.0.0/6",
  "172.0.0.0/12",
  "172.32.0.0/11",
  "172.64.0.0/10",
  "172.128.0.0/9",
  "173.0.0.0/8",
  "174.0.0.0/7",
  "176.0.0.0/4",
  "192.0.0.0/9",
  "192.128.0.0/11",
  "192.160.0.0/13",
  "192.169.0.0/16",
  "192.170.0.0/15",
  "192.172.0.0/14",
  "192.176.0.0/12",
  "192.192.0.0/10",
  "193.0.0.0/8",
  "194.0.0.0/7",
  "196.0.0.0/6",
  "200.0.0.0/5",
  "208.0.0.0/4",
];

interface WgTransferStats {
  rx_bytes: number;
  tx_bytes: number;
  last_handshake_sec: number;
  interface_up: boolean;
  underlay_notice?: string;
  underlay_reconnecting?: boolean;
  underlay_gave_up?: boolean;
  underlay_path_ok?: boolean;
  service_session_gone?: boolean;
  kill_switch_armed?: boolean;
  stalled?: boolean;
}

interface PeerInfo {
  id: string;
  assigned_ip?: string;
  status?: string;
  created_at?: number;
  dns_blocked_count?: number;
  shield_blocks?: unknown;
  shield_notices?: unknown;
  shield_preset?: string;
}

function readLocalFlag(key: string, defaultValue: "0" | "1"): boolean {
  try {
    const raw = localStorage.getItem(key);
    return (raw ?? defaultValue) === "1";
  } catch {
    return defaultValue === "1";
  }
}

function writeLocalFlag(key: string, enabled: boolean) {
  try {
    localStorage.setItem(key, enabled ? "1" : "0");
  } catch {
    // ignore quota / private mode
  }
}

/** Billing, peer create, and peer delete during a kill-switch recovery. */
async function fetchRecovery(
  url: string,
  init: RequestInit = {},
  budgetMs = RECOVERY_REQUEST_MS,
  authOptions: AuthFetchOptions = {},
): Promise<Response> {
  const limit = Math.max(1, Math.min(RECOVERY_REQUEST_MS, budgetMs));
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), limit);
  const pending = fetchWithAuth(url, { ...init, signal: controller.signal }, authOptions);
  try {
    return await Promise.race([
      pending,
      new Promise<Response>((_, reject) => {
        window.setTimeout(() => reject(new DOMException("timeout", "AbortError")), limit);
      }),
    ]);
  } catch (err) {
    pending.catch((late) => {
      if (late instanceof SessionExpiredError) {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      }
    });
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

interface DesktopDeviceMetadata {
  device_platform: string;
  device_model: string;
  device_os_version: string;
  client_version: string;
}

function fallbackDevicePlatform(): string {
  if (typeof navigator === "undefined") return "Desktop";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("android")) return "Android";
  if (ua.includes("windows")) return "Windows";
  if (ua.includes("mac os") || ua.includes("macintosh")) return "macOS";
  if (ua.includes("linux")) return "Linux";
  return "Desktop";
}

// Same display fields Android sends. device_name is omitted so a name set on
// the account page is not replaced when this device reconnects.
async function deviceMetadataForPeer(): Promise<DesktopDeviceMetadata> {
  try {
    const reported = await invoke<DesktopDeviceMetadata>("desktop_device_metadata");
    return {
      device_platform: reported.device_platform?.trim() || fallbackDevicePlatform(),
      device_model: reported.device_model?.trim() || "",
      device_os_version: reported.device_os_version?.trim() || "",
      client_version: reported.client_version?.trim() || "",
    };
  } catch {
    return {
      device_platform: fallbackDevicePlatform(),
      device_model: "",
      device_os_version: "",
      client_version: "",
    };
  }
}

function readStealthChoice(): StealthChoice {
  try {
    const raw = localStorage.getItem(LS_STEALTH);
    if (raw === "stealth" || raw === "1") return "stealth";
    if (raw === "udp" || raw === "0") return "udp";
    return "auto";
  } catch {
    return "auto";
  }
}

function writeStealthChoice(choice: StealthChoice) {
  try {
    localStorage.setItem(LS_STEALTH, choice);
  } catch {
    // ignore quota / private mode
  }
}

function isStickyStatusMessage(msg: string): boolean {
  return /stealth|kill switch|tap to reconnect|couldn't follow it/i.test(msg);
}

function applyExcludeLan(allowed: string[], excludeLan: boolean): string[] {
  if (!excludeLan || !allowed.includes("0.0.0.0/0")) return allowed;
  return [...allowed.filter((ip) => ip !== "0.0.0.0/0"), ...EXCLUDE_LAN_ALLOWED_IPS];
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatHandshakeAge(lastHandshakeSec: number): string {
  if (!lastHandshakeSec || lastHandshakeSec <= 0) return "—";
  const ageSec = Math.max(0, Math.floor(Date.now() / 1000 - lastHandshakeSec));
  if (ageSec < 60) return `${ageSec}s ago`;
  if (ageSec < 3600) return `${Math.floor(ageSec / 60)}m ago`;
  return `${Math.floor(ageSec / 3600)}h ago`;
}

function formatBillingDate(value?: string) {
  if (!value) return bt("period_end_fallback");
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value.slice(0, 10)
    : new Intl.DateTimeFormat(billingDateLocale(), { dateStyle: "medium" }).format(date);
}

function formatPurchaseDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value.slice(0, 10)
    : new Intl.DateTimeFormat(billingDateLocale(), { dateStyle: "medium" }).format(date);
}

function formatPurchaseAmount(cents?: number, currency?: string) {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "—";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100);
  const remainder = abs % 100;
  const value = remainder === 0 ? String(dollars) : `${dollars}.${String(remainder).padStart(2, "0")}`;
  if ((currency || "usd").toLowerCase() === "usd") return `${sign}$${value}`;
  return `${sign}${value} ${String(currency).toUpperCase()}`;
}

function purchasePlanLabel(plan?: string) {
  if (plan === "annual") return bt("plan_annual");
  if (plan === "monthly") return bt("plan_monthly");
  return "—";
}

function purchaseStatusLabel(status?: string) {
  switch (status) {
    case "completed": return bt("purchase_confirmed");
    case "pending": return bt("purchase_pending");
    case "failed": return bt("purchase_failed");
    case "refunded": return bt("purchase_refunded");
    default: return bt("purchase_pending");
  }
}

function purchaseStatusClass(status?: string) {
  switch (status) {
    case "completed": return "is-confirmed";
    case "failed": return "is-failed";
    case "refunded": return "is-refunded";
    default: return "is-pending";
  }
}

function PurchaseHistory({ status, loading, error }: { status: BillingStatus | null; loading: boolean; error: string }) {
  const payments = status?.payments;
  let body;
  if (Array.isArray(payments) && payments.length === 0) {
    body = <p className="purchase-empty">{bt("history_empty")}</p>;
  } else if (Array.isArray(payments)) {
    body = (
      <ul className="purchase-history">
        {payments.slice(0, 100).map((payment: PurchaseHistoryItem, index) => (
          <li key={`${payment.created_at}-${payment.amount_cents}-${index}`}>
            <div>
              <strong>{formatPurchaseDate(payment.created_at)}</strong>
              <span>{purchasePlanLabel(payment.plan)} · {formatPurchaseAmount(payment.amount_cents, payment.currency)}</span>
            </div>
            <b className={`purchase-status ${purchaseStatusClass(payment.status)}`}>{purchaseStatusLabel(payment.status)}</b>
          </li>
        ))}
      </ul>
    );
  } else if (loading && !error) {
    body = <p className="purchase-empty">{bt("history_loading")}</p>;
  } else if (error || !status) {
    body = <p className="purchase-empty">{bt("history_failed")}</p>;
  } else {
    body = <p className="purchase-empty">{bt("history_not_sent")}</p>;
  }
  return (
    <div className="purchase-history-block">
      <h4>{bt("history_title")}</h4>
      <p>{bt("history_sub")}</p>
      {body}
    </div>
  );
}

function routeLabelStyle(point: { x: number; y: number }): { left: string; top: string } {
  return {
    left: `${(point.x / WORLD_MAP_WIDTH) * 100}%`,
    top: `${(point.y / WORLD_MAP_HEIGHT) * 100}%`,
  };
}

function ConnectionMap({
  connected,
  connecting,
}: {
  connected: boolean;
  connecting: boolean;
}) {
  const server = projectLatLng(PARAGUAY_NODE.lat, PARAGUAY_NODE.lng);
  return (
    <section className={`connection-map ${connected ? "is-connected" : ""}`} aria-label="VeritasVPN server in Paraguay">
      <div className="map-topline"><span>SERVER LOCATION</span><span className="map-latency">{connected ? "ENCRYPTED" : connecting ? "CONNECTING" : "READY"}</span></div>
      <img className="world-map" src="/world-map.svg" alt="World map" />
      <svg className="route-overlay" viewBox={`0 0 ${WORLD_MAP_WIDTH} ${WORLD_MAP_HEIGHT}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <g className="map-destination" transform={`translate(${server.x.toFixed(1)} ${server.y.toFixed(1)})`}><circle className="map-pulse" r="24"/><circle r="10"/></g>
      </svg>
      <div className="route-label is-below" style={routeLabelStyle(server)}><span>SERVER</span><strong>Asunción, Paraguay</strong></div>
    </section>
  );
}

function PasswordStrength({ password }: { password: string }) {
  if (!password) return null;
  const score = passwordStrengthScore(password);
  const label = score === 4 ? "Strong" : score === 3 ? "Good" : score === 2 ? "Fair" : "Weak";
  const tone = score === 4 ? "strong" : score === 3 ? "good" : score === 2 ? "fair" : "weak";
  return (
    <div className={`password-strength score-${tone}`} aria-live="polite">
      <div className="password-strength-head">
        <span>Password strength</span>
        <strong>{label}</strong>
      </div>
      <div
        className="password-strength-track"
        role="progressbar"
        aria-valuenow={score}
        aria-valuemin={0}
        aria-valuemax={4}
      >
        <i style={{ width: `${(score / 4) * 100}%` }} />
      </div>
      <p className="password-strength-hint">10+ characters · uppercase · lowercase · number</p>
    </div>
  );
}

function AccountScreen({
  email,
  accountId,
  billingStatus,
  billingLoading,
  billingBusy,
  checkoutMethod,
  billingError,
  selectedPlan,
  showCancelConfirmation,
  onBack,
  onRefresh,
  onSelectPlan,
  onCheckout,
  paymentChoices,
  paymentChoice,
  onSelectPaymentChoice,
  stablecoinCheckoutOpen,
  onCancelClick,
  onCancelConfirm,
  onCancelDismiss,
  deletingAccount,
  deleteError,
  onDeleteAccount,
}: {
  email?: string;
  accountId: string;
  billingStatus: BillingStatus | null;
  billingLoading: boolean;
  billingBusy: boolean;
  checkoutMethod: string | null;
  billingError: string;
  selectedPlan: "premium_monthly" | "premium_annual";
  showCancelConfirmation: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onSelectPlan: (plan: "premium_monthly" | "premium_annual") => void;
  onCheckout: () => void;
  paymentChoices: PaymentChoice[];
  paymentChoice: PaymentChoice;
  onSelectPaymentChoice: (choice: PaymentChoice) => void;
  stablecoinCheckoutOpen: boolean;
  onCancelClick: () => void;
  onCancelConfirm: () => void;
  onCancelDismiss: () => void;
  deletingAccount: boolean;
  deleteError: string;
  onDeleteAccount: (password: string) => void;
}) {
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const renewal = getEarlyRenewalState(billingStatus);
  const premium = renewal.isPremium;
  const paymentPending = hasPendingBitcoinConfirmation(billingStatus);
  const price = selectedPlan === "premium_annual" ? "$30" : "$3";
  const formatOptionalDate = (iso?: string | null) => {
    if (!iso) return "";
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return "";
    return parsed.toLocaleDateString(billingDateLocale(), { year: "numeric", month: "long", day: "numeric" });
  };
  const extendBlockSentence = formatExtendBlockReason(
    renewal.blockReason,
    billingStatus?.current_period_end,
    renewal.availableFrom,
    formatOptionalDate,
  );
  useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const suffix = selectedPlan === "premium_annual" ? bt("per_year") : bt("per_month");
  const shownEmail = email?.trim() || "";
  const shownAccountId = accountId.trim();
  const requiresPassword = shownEmail.length > 0;
  return (
    <section className="plans-screen" aria-label="Account">
      <div className="plans-head">
        <button type="button" className="glass-icon-button" onClick={onBack} aria-label="Back">
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div>
          <p className="screen-eyebrow">SIGNED IN</p>
          <h2>Account</h2>
        </div>
      </div>
      <p className="screen-sub">Your account, plan, and Bitcoin payments.</p>
      <p className="account-disclosure">VeritasVPN stores your account email if you use one, an Account ID, device details for connected peers, and payment records. The Linux device name may be this computer's hostname.</p>
      {(shownEmail || shownAccountId) && (
        <div className="account-identity">
          {shownEmail && (
            <div>
              <span>EMAIL</span>
              <strong>{shownEmail}</strong>
            </div>
          )}
          {shownAccountId && (
            <div>
              <span>ACCOUNT ID</span>
              <strong className="account-id-value">{shownAccountId}</strong>
            </div>
          )}
        </div>
      )}

      <div className="billing-current">
        <div>
          <span>{bt("current_plan")}</span>
          <strong className={premium ? "premium" : ""}>
            {billingLoading && !billingStatus ? bt("checking_subscription") : premium ? bt("premium") : paymentPending ? bt("payment_pending") : bt("no_active_subscription")}
          </strong>
          {!billingLoading && premium && billingStatus?.current_period_end && (
            <small className="billing-period-end">
              <span>{bt("expires_label")}</span>
              <time dateTime={billingStatus.current_period_end}>{bt("expires_on", { date: formatBillingDate(billingStatus.current_period_end) })}</time>
            </small>
          )}
        </div>
        <button type="button" disabled={billingLoading} onClick={onRefresh}>
          {billingLoading ? <i className="button-spinner" /> : bt("refresh")}
        </button>
      </div>

      {billingError && <div className="billing-error">{billingError}</div>}
      {(paymentPending || renewal.pendingExtension) && (
        <div className="billing-cancellation-scheduled" role="status">
          <strong>{renewal.pendingExtension ? bt("pending_extension_title") : billingStatus?.payment_state === "awaiting_confirmation" ? bt("pending_received") : billingStatus?.payment_state === "awaiting_payment" ? bt("pending_waiting") : bt("pending_checking")}</strong>
          <span>{paymentStateSentence(billingStatus?.payment_state)}</span>
        </div>
      )}

      <div className="plan-card">
        <div className="plan-card-top">
          <h3>{bt("plan_title")}</h3>
          {premium && <span className="plan-current-pill">{bt("current_pill")}</span>}
        </div>
        <div className="plan-price">{price}<small>{suffix}</small></div>
        <ul className="plan-features">
          <li>{bt("feature_egress")}</li>
          <li>{bt("feature_devices")}</li>
          <li>{bt("feature_checkout")}</li>
          <li>{bt("feature_access")}</li>
        </ul>
      </div>

      {premium && <div className="billing-active">{bt("premium_active")}</div>}

      {paymentReviewCopyKey(billingStatus?.last_payment_review) && (
        <div className="billing-cancellation-scheduled" role="status" data-payment-review>
          <span>{bt(paymentReviewCopyKey(billingStatus?.last_payment_review)!)}</span>
        </div>
      )}

      {extendBlockSentence && (
        <div className="billing-cancellation-scheduled" role="status">
          <span>{extendBlockSentence}</span>
        </div>
      )}

      {renewal.showCheckout && (
        <>
          <div className="billing-plan-options">
            <button type="button" className={selectedPlan === "premium_monthly" ? "selected" : ""} onClick={() => onSelectPlan("premium_monthly")}>
              <strong>{bt("monthly")}</strong>
              <span>{bt("monthly_detail")}</span>
            </button>
            <button type="button" className={selectedPlan === "premium_annual" ? "selected" : ""} onClick={() => onSelectPlan("premium_annual")}>
              <strong>{bt("annual")}</strong>
              <span>{bt("annual_detail")}</span>
            </button>
          </div>
          <div className="billing-pay-copy">
            <h4>{premium ? bt("add_more_time") : bt("pay_privately")}</h4>
            <p>{premium && formatOptionalDate(billingStatus?.current_period_end) ? bt("extend_starts_on", { date: formatOptionalDate(billingStatus?.current_period_end) }) : bt("pay_copy")}</p>
          </div>
          {hasStablecoinChoice(paymentChoices) && (
            <div className="billing-plan-options billing-pay-choice" role="group" aria-label={bt("pay_choice_label")}>
              {paymentChoices.map((choice) => (
                <button
                  type="button"
                  key={choice}
                  className={paymentChoice === choice ? "selected" : ""}
                  aria-pressed={paymentChoice === choice}
                  disabled={billingBusy || checkoutMethod !== null}
                  onClick={() => onSelectPaymentChoice(choice)}
                >
                  <strong>{bt(choice === "bitcoin" ? "pay_choice_bitcoin" : choice === "usdc" ? "pay_choice_usdc" : "pay_choice_usdt")}</strong>
                </button>
              ))}
            </div>
          )}
          {hasStablecoinChoice(paymentChoices) && (paymentChoice === "usdc" || paymentChoice === "usdt") && (
            <p className="billing-pay-choice-note">{bt("pay_choice_stablecoin_note")}</p>
          )}
          <div className="billing-actions">
            <button type="button" disabled={billingBusy || checkoutMethod !== null} onClick={onCheckout}>
              {checkoutMethod === "moonpay"
                ? bt("opening_stablecoin_checkout")
                : checkoutMethod === "btcpay"
                  ? bt("opening_checkout")
                  : paymentChoice === "usdc" || paymentChoice === "usdt"
                    ? bt("pay_with_stablecoin", { asset: paymentChoice.toUpperCase() })
                    : bt("pay_with_bitcoin")}
            </button>
          </div>
          {stablecoinCheckoutOpen && (
            <div className="billing-cancellation-scheduled" role="status">
              <span>{bt("stablecoin_checkout_open")}</span>
            </div>
          )}
        </>
      )}

      {premium ? (
        <>
          {billingStatus?.cancel_at_period_end ? (
            <div className="billing-cancellation-scheduled" role="status">
              <strong>{bt("cancellation_scheduled")}</strong>
              <span>
                {bt("cancellation_scheduled_detail", { date: formatBillingDate(billingStatus.current_period_end) })}
              </span>
            </div>
          ) : (
            <button type="button" className="billing-cancel" disabled={billingBusy} onClick={onCancelClick}>
              {bt("cancel_at_end")}
            </button>
          )}
          {showCancelConfirmation && (
            <div className="billing-cancel-confirm" role="alertdialog" aria-modal="true">
              <strong>{bt("schedule_cancellation")}</strong>
              <p>{bt("schedule_cancellation_detail", { date: formatBillingDate(billingStatus?.current_period_end) })}</p>
              <div>
                <button type="button" disabled={billingBusy} onClick={onCancelDismiss}>{bt("keep_premium")}</button>
                <button type="button" disabled={billingBusy} onClick={onCancelConfirm}>{billingBusy ? bt("scheduling") : bt("confirm_cancellation")}</button>
              </div>
            </div>
          )}
        </>
      ) : null}
      <PurchaseHistory status={billingStatus} loading={billingLoading} error={billingError} />
      <div className="account-delete">
        <h4>Delete account</h4>
        <p>Permanently deletes this account, signs you out, and removes the data we store for it. This cannot be undone.</p>
        {!showDeleteConfirmation ? (
          <button type="button" className="account-delete-button" onClick={() => setShowDeleteConfirmation(true)} disabled={deletingAccount}>
            Delete account
          </button>
        ) : (
          <div className="billing-cancel-confirm" role="alertdialog" aria-modal="true">
            <strong>Delete this account?</strong>
            <p>{requiresPassword ? "Enter your password to confirm. You will be signed out of this device." : "Complete the security check to confirm. You will be signed out of this device."}</p>
            {requiresPassword && (
              <label className="account-delete-password">
                Password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={deletePassword}
                  onChange={(event) => setDeletePassword(event.target.value)}
                  disabled={deletingAccount}
                />
              </label>
            )}
            {deleteError && <div className="billing-error">{deleteError}</div>}
            <div>
              <button type="button" disabled={deletingAccount} onClick={() => { setShowDeleteConfirmation(false); setDeletePassword(""); }}>Keep my account</button>
              <button
                type="button"
                disabled={deletingAccount || (requiresPassword && deletePassword.trim().length === 0)}
                onClick={() => onDeleteAccount(deletePassword)}
              >
                {deletingAccount ? "Deleting…" : "Delete account permanently"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function PaymentCheckoutScreen({
  checkoutUrl,
  onClose,
  onRefreshPlan,
  onCompleted,
}: {
  checkoutUrl: string;
  onClose: () => void;
  onRefreshPlan: () => void;
  onCompleted: () => void;
}) {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== "https://veritasvpn.cloud") return;
      const data = event.data as { source?: string; status?: string } | null;
      if (data?.source === "veritas-billing" && data.status === "settled") {
        onCompleted();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onCompleted]);
  return (
    <section className="checkout-screen">
      <div className="checkout-head">
        <button type="button" className="plans-back" onClick={onClose}>← Back</button>
        <div>
          <strong>Secure crypto checkout</strong>
          <span>Payment is processed by BTCPay Server</span>
        </div>
        <button type="button" className="checkout-check" onClick={onRefreshPlan}>Check payment</button>
      </div>
      {loading && <div className="checkout-progress" role="status">Loading checkout…</div>}
      <iframe
        className="checkout-frame"
        title="VeritasVPN secure checkout"
        src={checkoutUrl}
        onLoad={() => setLoading(false)}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      />
    </section>
  );
}

function transportLabel(transport: string): string | null {
  if (transport === "udp") return "Direct UDP";
  if (transport === "stealth") return "Stealth";
  if (transport === "switching") return "Switching to Stealth…";
  return null;
}

function connectingCopy(transport: string): { title: string; body: string } {
  if (transport === "switching") {
    return {
      title: "SWITCHING TO STEALTH",
      body: "UDP did not complete a handshake. Switching to Stealth.",
    };
  }
  if (transport === "stealth") {
    return {
      title: "CONNECTING OVER STEALTH",
      body: "Connecting over Stealth. WireGuard stays inside the VPN.",
    };
  }
  return {
    title: "ESTABLISHING SECURE CONNECTION",
    body: "Creating secure keys and validating encrypted internet access.",
  };
}

function HomeStage({
  connected,
  connecting,
  subscriptionChecked,
  subscriptionActive,
  transport,
  blocked,
  onSwitchToStealth,
  onDismissBlocked,
  wgStats,
  dnsBlockedThisSession,
  dnsGateway,
  shieldRows,
  shieldBanner,
  onOpenShield,
  statusMsg,
  statusSticky,
  onConnect,
  onDisconnect,
  onGetPremium,
  onDismissStatus,
  restorePending,
  serviceHold,
  onServiceBlockedTap,
  dataUsage,
  dataUsageError,
  onResetDataUsage,
}: {
  connected: boolean;
  connecting: boolean;
  subscriptionChecked: boolean;
  subscriptionActive: boolean;
  transport: string;
  blocked: { visible: boolean; offerStealth: boolean; suggestOtherNetwork: boolean };
  onSwitchToStealth: () => void;
  onDismissBlocked: () => void;
  wgStats: WgTransferStats | null;
  dnsBlockedThisSession: number | null;
  dnsGateway: string | null;
  shieldRows: ReturnType<typeof shieldCategoryRows>;
  shieldBanner: string;
  onOpenShield: () => void;
  statusMsg: string;
  statusSticky: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onGetPremium: () => void;
  onDismissStatus: () => void;
  restorePending: boolean;
  /** Service is down after Protected. Shows Not connected; the circle only points at the service card. */
  serviceHold: boolean;
  /** Feedback only: points at the service card. It never connects or disconnects. */
  onServiceBlockedTap: () => void;
  dataUsage?: DataUsageStore;
  dataUsageError?: string;
  onResetDataUsage?: () => void;
}) {
  const reconnectHold = !serviceHold && /^reconnecting/i.test(statusMsg);
  // Nothing is reconnecting while the service is down, so the hero says
  // Not connected (the idle look) and the orange card explains why.
  const phase: HeroPhase = serviceHold
    ? "ready"
    : reconnectHold
    ? "reconnecting"
    : connected
      ? "protected"
      : connecting
        ? "connecting"
        : !subscriptionChecked
          ? "checking"
          : subscriptionActive
            ? "ready"
            : "upsell";
  const onClick = serviceHold
    ? onServiceBlockedTap
    : (connecting && !reconnectHold) || !subscriptionChecked || (restorePending && !connected)
    ? null
    : connected || reconnectHold
      ? onDisconnect
      : subscriptionActive
        ? onConnect
        : onGetPremium;
  const copy = connectingCopy(transport);
  const label = transportLabel(transport);
  const hideStatus = reconnectHold
    || (serviceHold && /^reconnecting/i.test(statusMsg))
    || (connecting && /^(connecting|creating secure)/i.test(statusMsg));
  return (
    <section className="home-stage">
      {(connected || connecting) && !serviceHold && (
        <div className="home-status">
          {connected && !reconnectHold ? (
            <>
              <p className="home-kicker">CONNECTION SECURED</p>
              {label && (
                <span className={`transport-chip${transport === "switching" ? " is-switching" : ""}`}>{label}</span>
              )}
            </>
          ) : (
            <>
              <p className="home-kicker is-connecting">{reconnectHold ? "Reconnecting…" : copy.title}</p>
              <p className="home-status-body">{reconnectHold ? "The network changed. The VPN will reconnect on its own." : copy.body}</p>
            </>
          )}
        </div>
      )}
      <HeroConnectControl phase={phase} onClick={onClick} feedbackOnly={serviceHold} />
      {blocked.visible && !serviceHold && (
        <div className="blocked-network-card" role="status">
          <p>{BLOCKED_MESSAGE}</p>
          <p className="blocked-network-hint">{OTHER_NETWORK}</p>
          <div className="blocked-network-actions">
            {blocked.offerStealth && (
              <button type="button" onClick={onSwitchToStealth}>Switch to Stealth</button>
            )}
          </div>
          <button type="button" className="blocked-network-dismiss" onClick={onDismissBlocked}>
            Dismiss
          </button>
        </div>
      )}
      {connected && wgStats && !reconnectHold && !serviceHold && (
        <div className="live-stats" aria-label="Live tunnel statistics">
          <span className="live-stats-label">LIVE STATS</span>
          <div className="live-stats-row">
            <div><strong>{formatBytes(wgStats.rx_bytes)}</strong><span>Download</span></div>
            <div><strong>{formatBytes(wgStats.tx_bytes)}</strong><span>Upload</span></div>
            <div><strong>{formatHandshakeAge(wgStats.last_handshake_sec)}</strong><span>Handshake</span></div>
          </div>
          {dnsBlockedThisSession !== null && (
            <div className="live-stats-dns">
              <span>Shield blocked this session</span>
              <strong>{dnsBlockedThisSession}</strong>
            </div>
          )}
          {shieldBanner && (
            <button type="button" className="live-stats-shield-banner" onClick={onOpenShield}>
              {shieldBanner}
            </button>
          )}
          {shieldRows.filter((row) => row.enabled).map((row) => (
            <div key={row.group} className="live-stats-dns">
              <span>{row.label}</span>
              <strong>{row.today} today · {row.week} this week</strong>
            </div>
          ))}
          {shieldRows.some((row) => row.enabled) && (
            <p className="live-stats-shield-note">Today and this week are UTC, for this account.</p>
          )}
          <div className="live-stats-dns-status" role="status">
            <strong>Veritas Shield on</strong>
            <span>
              {dnsGateway ? `Gateway ${dnsGateway}` : "Tunnel gateway"}
              {" · DNS blocks for the filters that are on. Ads or trackers inside a page can still run. Well-known public DoH resolvers are blocked."}
            </span>
          </div>
          <p className="killswitch-status">Kill switch on. Non-VPN traffic stays blocked until you disconnect.</p>
        </div>
      )}
      {dataUsage && onResetDataUsage && (
        <DataUsageCard usage={dataUsage} error={dataUsageError || ""} onReset={onResetDataUsage} />
      )}
      {statusMsg && !hideStatus && (
        <div className={`status-msg ${connected ? "ok" : connecting ? "info" : "warn"} ${statusSticky ? "sticky" : ""}`}>
          <span>{statusMsg}</span>
          {statusSticky && (
            <button type="button" className="status-dismiss" onClick={onDismissStatus} aria-label="Dismiss">
              Dismiss
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [mode, setMode] = useState<AuthMode>("signin");
  const [method, setMethod] = useState<AuthMethod>("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [newAccountId, setNewAccountId] = useState("");
  const [accountIdCopied, setAccountIdCopied] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [verificationResendEmail, setVerificationResendEmail] = useState("");
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const [resendLoading, setResendLoading] = useState(false);
  const [forgotPassword, setForgotPassword] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [connected, setConnected] = useState(false);
  const [tunnelMode, setTunnelMode] = useState<TunnelMode>("");
  const [peerId, setPeerId] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [subscriptionActive, setSubscriptionActive] = useState(false);
  const [subscriptionChecked, setSubscriptionChecked] = useState(false);
  const [billingStatus, setBillingStatus] = useState<BillingStatus | null>(null);
  const [showPlans, setShowPlans] = useState(false);
  const [billingBusy, setBillingBusy] = useState(false);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState("");
  const [selectedPlan, setSelectedPlan] = useState<"premium_monthly" | "premium_annual">("premium_monthly");
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [checkoutSettlementPending, setCheckoutSettlementPending] = useState(false);
  const [checkoutMethod, setCheckoutMethod] = useState<string | null>(null);
  // B9: payment options from /methods and the stablecoin checkout opened in the system browser.
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethods | null>(null);
  const [paymentChoice, setPaymentChoice] = useState<PaymentChoice>("bitcoin");
  const [stablecoinCheckoutOpen, setStablecoinCheckoutOpen] = useState(false);
  const [showCancelConfirmation, setShowCancelConfirmation] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showNetworkMap, setShowNetworkMap] = useState(false);
  const [showSignOutConfirm, setShowSignOutConfirm] = useState(false);
  const [showTunnelSettings, setShowTunnelSettings] = useState(false);
  const [showShieldSettings, setShowShieldSettings] = useState(false);
  const [shieldFlags, setShieldFlags] = useState<ShieldFlags>(() => {
    reconcileShieldExpiry();
    return readShieldFlags();
  });
  const [shieldControl, setShieldControl] = useState<ShieldControlState>(() => readShieldControl());
  const [shieldClockMs, setShieldClockMs] = useState(() => Date.now());
  const shieldSyncInFlight = useRef(false);
  const [shieldNoticePrefs, setShieldNoticePrefs] = useState(() => readShieldNoticePrefs());
  const [shieldBlocks, setShieldBlocks] = useState<ShieldBlocks | null>(null);
  const [shieldBanner, setShieldBanner] = useState("");
  const [shieldError, setShieldError] = useState("");
  const noticeSeenRef = useRef<string[]>([]);
  const noticeSentAtRef = useRef(0);
  const [showStealthSettings, setShowStealthSettings] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showConnectionHistory, setShowConnectionHistory] = useState(false);
  const [historyStore, setHistoryStore] = useState<ConnectionHistoryStore>(() => emptyHistoryStore(false));
  const [historyError, setHistoryError] = useState("");
  const historyStoreRef = useRef<ConnectionHistoryStore>(emptyHistoryStore(false));
  const historySessionMonotonicStartRef = useRef<number | null>(null);
  const historyPrevConnectedRef = useRef(false);
  const [showTrustedWifi, setShowTrustedWifi] = useState(false);
  const [trustedWifiStore, setTrustedWifiStore] = useState<TrustedWifiStore>(() => emptyTrustedWifiStore());
  const [trustedWifiError, setTrustedWifiError] = useState("");
  const [trustedWifiPermissionDenied, setTrustedWifiPermissionDenied] = useState(false);
  const trustedWifiStoreRef = useRef<TrustedWifiStore>(emptyTrustedWifiStore());
  const lastWifiHashRef = useRef<string | null>(null);
  const pendingTrustSsidRef = useRef<string | null>(null);
  const [pendingTrustSsid, setPendingTrustSsid] = useState<string | null>(null);
  const [diagEndpoint, setDiagEndpoint] = useState("");
  const [lastError, setLastError] = useState(() => {
    const stored = readStoredLastError();
    return stored === "none" ? "" : stored;
  });
  const [excludeLan, setExcludeLan] = useState(() => readLocalFlag(LS_EXCLUDE_LAN, "0"));
  const [capabilities] = useState<PlatformCapabilities>(() => platformCapabilities());
  const [startWithWindows, setStartWithWindows] = useState(false);
  const [stealthMode, setStealthMode] = useState<StealthChoice>(() => (capabilities.stealth ? readStealthChoice() : "udp"));
  const [blockedDismissed, setBlockedDismissed] = useState(false);
  const [blockedStep, setBlockedStep] = useState({ visible: false, offerStealth: false, suggestOtherNetwork: false });
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const blockedAttemptRef = useRef(0);
  const blockedClockRef = useRef<BlockedClock>(initialBlockedClock());
  const blockedDismissedRef = useRef(false);
  const [transport, setTransport] = useState<"" | "udp" | "stealth" | "switching">("");
  const [killSwitchLeftover, setKillSwitchLeftover] = useState(false);
  const [killSwitchBusy, setKillSwitchBusy] = useState(false);
  const [serviceCard, setServiceCard] = useState<ServiceCard | null>(null);
  const [serviceDegraded, setServiceDegraded] = useState(false);
  const [serviceFollowup, setServiceFollowup] = useState<string | null>(null);
  const [serviceBusy, setServiceBusy] = useState<null | "restart" | "restore">(null);
  const [serviceInternetCleared, setServiceInternetCleared] = useState(false);
  // Counts Connect taps made while the service is down. The card pulses on each one.
  const [serviceAttention, setServiceAttention] = useState(0);
  // The short "You tapped Connect" line stays in the card until the service answers.
  const [serviceTapNoted, setServiceTapNoted] = useState(false);
  const serviceCardRef = useRef<HTMLDivElement | null>(null);
  // The tray listener is registered once, so it reads the held state from here.
  const serviceHeldRef = useRef(false);
  serviceHeldRef.current = serviceHeldFromProtected(serviceCard);
  const [reconnectToApply, setReconnectToApply] = useState(false);
  const [statusSticky, setStatusSticky] = useState(false);
  const [wgStats, setWgStats] = useState<WgTransferStats | null>(null);
  const [dataUsage, setDataUsage] = useState<DataUsageStore>(() => emptyUsageStore());
  const [dataUsageError, setDataUsageError] = useState("");
  const dataUsageRef = useRef<DataUsageStore>(emptyUsageStore());
  const dataUsageBaselineRef = useRef<SampleBaseline | null>(null);
  const dataUsageLastSaveRef = useRef(0);
  const [dnsBlockedCount, setDnsBlockedCount] = useState<number | null>(null);
  const [dnsBlockedBaseline, setDnsBlockedBaseline] = useState<number | null>(null);
  const [dnsGateway, setDnsGateway] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState("");
  const connectPeerRef = useRef("");
  const authBootstrapGenerationRef = useRef(0);
  const userDisconnectedRef = useRef(false);
  const handleDisconnectRef = useRef<() => Promise<void>>(async () => {});
  const handleConnectRef = useRef<() => Promise<void>>(async () => {});
  const clearReconnectTimerRef = useRef<() => void>(() => {});
  const hadGoodHandshakeRef = useRef(false);
  const hadInterfaceUpRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectingRef = useRef(false);
  const attemptReconnectRef = useRef<(opts?: { once?: boolean }) => Promise<void>>(async () => {});
  const recoveryActiveRef = useRef(false);
  const recoveryAttemptRef = useRef(false);
  const recoveryGenerationRef = useRef(0);
  const recoveryGaveUpRef = useRef(false);
  const peerGoneLatchedRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const settingsCogRef = useRef<HTMLButtonElement>(null);
  const peerIdRef = useRef("");
  const subscriptionActiveRef = useRef(subscriptionActive);
  const connectedRef = useRef(connected);
  const connectingRef = useRef(connecting);
  const excludeLanRef = useRef(excludeLan);
  const stealthModeRef = useRef(stealthMode);
  const pendingStealthApplyRef = useRef(false);
  const shieldFlagsRef = useRef(shieldFlags);
  const shieldWriteGen = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const bootstrapGeneration = authBootstrapGenerationRef.current;
    initializeSecureAuth()
      .then(() => {
        if (!cancelled && bootstrapGeneration === authBootstrapGenerationRef.current) {
          setUser(getStoredUser());
        }
      })
      .catch(() => {
        if (!cancelled && bootstrapGeneration === authBootstrapGenerationRef.current) setUser(null);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => { peerIdRef.current = peerId; }, [peerId]);
  useEffect(() => { subscriptionActiveRef.current = subscriptionActive; }, [subscriptionActive]);
  useEffect(() => { connectedRef.current = connected; }, [connected]);
  useEffect(() => { connectingRef.current = connecting; }, [connecting]);
  useEffect(() => { excludeLanRef.current = excludeLan; }, [excludeLan]);
  useEffect(() => { stealthModeRef.current = stealthMode; }, [stealthMode]);
  useEffect(() => { shieldFlagsRef.current = shieldFlags; }, [shieldFlags]);

  const restoringRef = useRef(false);
  const serviceTrackRef = useRef(initialHealthTrack(Date.now()));
  const serviceDegradedRef = useRef(false);
  const restoreLeftoverKillSwitch = useCallback(async () => {
    if (!capabilities.killSwitch || connectedRef.current || connectingRef.current) return;
    restoringRef.current = true;
    setKillSwitchBusy(true);
    try {
      // Windows keeps the lock across a crash. Opening the app must not drop it.
      // The button is the Repair action. Linux still clears a leftover in place.
      const command = capabilities.os === "windows" ? "repair_kill_switch" : "clear_stale_kill_switch";
      const status = await invoke<StaleKillSwitchStatus>(command);
      if (connectedRef.current || connectingRef.current) return;
      const cleared = status.cleared || !status.blocked;
      setKillSwitchLeftover(status.blocked && !status.cleared);
      // The leftover banner is gone; do not keep "stays blocked until you
      // tap Restore internet" on the status card.
      setStatusMsg((current) => {
        if (cleared && /stays blocked until you tap Restore internet/i.test(current)) {
          return statusAfterRestore(true);
        }
        return current;
      });
    } catch {
      // A failed command is not proof of a leftover firewall, and its text
      // must never reach the screen.
    } finally {
      restoringRef.current = false;
      setKillSwitchBusy(false);
    }
  }, [capabilities.killSwitch, capabilities.os]);

  useEffect(() => {
    if (!capabilities.killSwitch) return;
    void invoke<ConnectResult>("recovery_close", { releaseLock: false }).catch(() => undefined);
    if (capabilities.os === "windows") {
      void invoke<StaleKillSwitchStatus>("clear_stale_kill_switch")
        .then((status) => {
          if (connectedRef.current || connectingRef.current) return;
          setKillSwitchLeftover(status.blocked && !status.cleared);
        })
        .catch(() => undefined);
      return;
    }
    void restoreLeftoverKillSwitch();
  }, [capabilities.killSwitch, capabilities.os, restoreLeftoverKillSwitch]);

  useEffect(() => {
    if (connected) setKillSwitchLeftover(false);
  }, [connected]);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setTimeout(() => setResetCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resetCooldown]);

  const expireAndReturnToSignIn = useCallback(() => {
    if (user) clearCachedBillingStatus(user.account_id);
    setSubscriptionActive(false);
    setSubscriptionChecked(false);
    setBillingStatus(null);
    setCheckoutUrl(null);
    setShowPlans(false);
    setShowStealthSettings(false);
    setShowTunnelSettings(false);
    setShowShieldSettings(false);
    setShowSettings(false);
    // Tear down tunnel + kill switch like manual sign-out (expiry previously left VPN up).
    userDisconnectedRef.current = true;
    clearReconnectTimerRef.current();
    if (connectedRef.current || connectingRef.current) {
      void handleDisconnectRef.current();
    }
    void doSignOut();
    setUser(null);
  }, [user]);

  useEffect(() => {
    const onExpired = () => expireAndReturnToSignIn();
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [expireAndReturnToSignIn]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !user) return;
      void validateSessionOnResume().then((ok) => {
        if (!ok) expireAndReturnToSignIn();
      });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [user, expireAndReturnToSignIn]);

  const refreshBillingStatus = useCallback(async () => {
    if (!user) return null;
    setBillingLoading(true);
    try {
      const response = await fetchWithAuth(`${AUTH_API}/api/v1/billing/status`);
      const status = await readBillingJson<BillingStatus>(response, "status");
      setBillingStatus(status);
      setSubscriptionActive(status.is_premium === true);
      setSubscriptionChecked(true);
      writeCachedBillingStatus(user.account_id, status);
      setBillingError("");
      return status;
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        expireAndReturnToSignIn();
        return null;
      }
      const hadCached = billingStatus !== null || readCachedBillingStatus(user.account_id) !== null;
      if (!hadCached) {
        setBillingStatus(null);
        setSubscriptionActive(false);
        setBillingError(billingErrorMessage(err, "status"));
      }
      setSubscriptionChecked(true);
      return billingStatus;
    } finally {
      setBillingLoading(false);
    }
  }, [user, billingStatus, expireAndReturnToSignIn]);

  useEffect(() => {
    if (!user) {
      setSubscriptionActive(false);
      setSubscriptionChecked(false);
      setBillingStatus(null);
      return;
    }
    const cached = readCachedBillingStatus(user.account_id);
    if (cached) {
      setBillingStatus(cached);
      setSubscriptionActive(cached.is_premium === true);
      setSubscriptionChecked(true);
    } else {
      setSubscriptionChecked(false);
    }
    refreshBillingStatus().catch(() => undefined);
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!capabilities.stealth && stealthMode !== "udp") {
      setStealthMode("udp");
      writeStealthChoice("udp");
    }
  }, [capabilities.stealth, stealthMode]);

  useEffect(() => {
    if (!isRecordableError(statusMsg)) return;
    const safe = sanitizeError(statusMsg);
    if (safe === "none") return;
    setLastError(safe);
    writeStoredLastError(safe);
  }, [statusMsg]);

  useEffect(() => {
    if (!statusMsg) return;
    if (statusSticky || isStickyStatusMessage(statusMsg)) return;
    if (/^reconnecting/i.test(statusMsg)) return;
    const t = window.setTimeout(() => setStatusMsg(""), 8000);
    return () => window.clearTimeout(t);
  }, [statusMsg, statusSticky]);

  const dismissStatus = useCallback(() => {
    setStatusMsg("");
    setStatusSticky(false);
  }, []);

  const showStatus = useCallback((msg: string, sticky = false) => {
    const shown = displayStatus(msg);
    setStatusSticky(sticky || isStickyStatusMessage(shown));
    setStatusMsg(shown);
  }, []);

  useEffect(() => {
    if (!connecting) return;
    const epoch = connectEpochRef.current;
    const timer = window.setTimeout(async () => {
      const preliminary = connectWatchdogAction({
        epoch,
        activeEpoch: connectEpochRef.current,
        connecting: connectingRef.current,
        disconnectMessage: "",
      });
      if (preliminary === "ignore" && !recoveryAttemptRef.current) return;
      if (!connectingRef.current && !recoveryAttemptRef.current) return;
      if (recoveryAttemptRef.current) {
        if (recoveryActiveRef.current) {
          recoveryGenerationRef.current += 1;
          recoveryActiveRef.current = false;
          recoveryGaveUpRef.current = true;
          void invoke<ConnectResult>("recovery_close", { releaseLock: true }).catch(() => undefined);
        }
        setStatusSticky(true);
        setStatusMsg("Tap to reconnect");
        return;
      }
      const timedOutPeer = connectPeerRef.current;
      connectPeerRef.current = "";
      const disconnected = await invoke<ConnectResult>("disconnect_wireguard", { soft: true }).catch(() => undefined);
      const action = connectWatchdogAction({
        epoch,
        activeEpoch: connectEpochRef.current,
        connecting: connectingRef.current,
        disconnectMessage: disconnected?.message ?? "",
      });
      if (action !== "fail") return;
      if (timedOutPeer) {
        await fetchWithAuth(`${AUTH_API}/api/v1/wg/peers/${timedOutPeer}`, {
          method: "DELETE",
        }, { background: true }).catch(() => undefined);
      }
      setConnecting(false);
      setConnected(false);
      setTunnelMode("");
      setTransport("");
      setPeerId("");
      setStatusSticky(true);
      setStatusMsg("Connection timed out. Check your network and try again.");
    }, capabilities.killSwitch ? CONNECT_WATCHDOG_MS : CONNECT_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [connecting, transport, capabilities.killSwitch]);

  useEffect(() => {
    if ((!checkoutUrl && !checkoutSettlementPending && !stablecoinCheckoutOpen) || !user) return;
    let billingInFlight = false;
    let timer = 0;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      if (billingInFlight) {
        timer = window.setTimeout(tick, 3000);
        return;
      }
      billingInFlight = true;
      let delay = 3000;
      refreshBillingStatus().finally(() => {
        billingInFlight = false;
      }).then((status) => {
        if (stablecoinCheckoutOpen) delay = statusPollDelayMs(status?.poll_after_seconds);
        if (status?.is_premium && (!stablecoinCheckoutOpen || !hasPendingBitcoinConfirmation(status))) {
          setCheckoutUrl(null);
          setCheckoutSettlementPending(false);
          setStablecoinCheckoutOpen(false);
          setShowPlans(checkoutSettlementPending);
          setBillingError("");
        }
      }).catch(() => undefined).finally(() => {
        if (!stopped) timer = window.setTimeout(tick, delay);
      });
    };
    timer = window.setTimeout(tick, 3000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [checkoutUrl, checkoutSettlementPending, stablecoinCheckoutOpen, user, refreshBillingStatus]);

  useEffect(() => {
    if (!showPlans || !user) return;
    let cancelled = false;
    fetchWithAuth(AUTH_API + "/api/v1/billing/methods")
      .then(async (response) => (response.ok ? ((await response.json()) as PaymentMethods) : null))
      .then((methods) => {
        if (!cancelled) setPaymentMethods(methods && typeof methods === "object" ? methods : null);
      })
      .catch(() => {
        if (!cancelled) setPaymentMethods(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showPlans, user]);

  useEffect(() => {
    if (!user) prewarmTurnstile();
  }, [user]);

  const switchMode = useCallback((next: AuthMode) => {
    setMode(next);
    setMethod("email");
    setError("");
    setNotice("");
    setVerificationResendEmail("");
    setPendingVerificationEmail(null);
    setNewAccountId("");
    setForgotPassword(false);
  }, []);

  const switchMethod = useCallback((next: AuthMethod) => {
    setMethod(next);
    setError("");
    setNotice("");
    setNewAccountId("");
  }, []);

  const handleAuth = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");
    setVerificationResendEmail("");
    if (method === "email" && mode === "signup") {
      const validationError = validateSignupPassword(password, confirmPassword);
      if (validationError) {
        setError(validationError);
        return;
      }
    }
    setLoading(true);
    try {
        if (method === "accountId") {
          if (mode === "signin") {
          let u: User;
          try {
            u = await doSignInAccountId(accountId);
          } catch (err) {
            if (!isTurnstileRequiredError(err)) throw err;
            const turnstileToken = await obtainTurnstileToken();
            u = await doSignInAccountId(accountId, turnstileToken);
          }
          setUser(u);
          setAccountId("");
        } else {
          const turnstileToken = await obtainTurnstileToken();
          const u = await doRegisterAnonymous(turnstileToken);
          setNewAccountId(u.account_id);
          setUser(u);
        }
      } else if (mode === "signin") {
        let u: User;
        try {
          u = await doSignIn(email, password);
        } catch (err) {
          if (!isTurnstileRequiredError(err)) throw err;
          const turnstileToken = await obtainTurnstileToken();
          u = await doSignIn(email, password, turnstileToken);
        }
        setUser(u);
        setEmail("");
        setPassword("");
      } else {
        const turnstileToken = await obtainTurnstileToken();
        const u = await doSignUp(email, password, turnstileToken);
        setUser(u);
        setEmail("");
        setPassword("");
        setConfirmPassword("");
      }
    } catch (err) {
      if (err instanceof VerificationRequiredError) {
        if (mode === "signup" && method === "email") {
          setPendingVerificationEmail(err.email);
          setError("");
        } else {
          setVerificationResendEmail(err.email);
          setError(err.message);
        }
      } else if (err instanceof AccountAlreadyExistsError) {
        setVerificationResendEmail(err.email);
        setError(err.message);
      } else {
        setError(toUserMessage(err));
      }
    } finally {
      setLoading(false);
    }
  }, [email, password, confirmPassword, accountId, mode, method]);

  const handleResetPassword = useCallback(async () => {
    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      await resetPassword(email);
      setResetSent(true);
      setResetCooldown(30);
    } catch (err) {
      setError(toUserMessage(err));
    } finally {
      setLoading(false);
    }
  }, [email]);

  const handleResendVerification = useCallback(async (targetEmail?: string) => {
    const emailToResend = targetEmail || verificationResendEmail;
    if (!emailToResend) return;
    setResendLoading(true);
    setNotice("");
    try {
      await resendVerification(emailToResend);
      setError("");
      if (!targetEmail) setVerificationResendEmail("");
      setNotice(`A new verification link was sent to ${emailToResend}.`);
    } catch (err) {
      setError(toUserMessage(err));
    } finally {
      setResendLoading(false);
    }
  }, [verificationResendEmail]);

  const closeSettings = useCallback(() => setShowSettings(false), []);

  const openNetworkMap = useCallback(() => {
    setShowSettings(false);
    setShowNetworkMap(true);
    setShowPlans(false);
    setShowTunnelSettings(false);
    setShowStealthSettings(false);
    setShowShieldSettings(false);
    setShowHelp(false);
    setShowConnectionHistory(false);
    setShowTrustedWifi(false);
  }, []);

  const openConnectionHistory = useCallback(() => {
    setShowSettings(false);
    setShowConnectionHistory(true);
    setShowTrustedWifi(false);
    setShowPlans(false);
    setShowTunnelSettings(false);
    setShowStealthSettings(false);
    setShowShieldSettings(false);
    setShowNetworkMap(false);
    setShowHelp(false);
  }, []);

  const openTrustedWifi = useCallback(() => {
    setShowSettings(false);
    setShowTrustedWifi(true);
    setShowConnectionHistory(false);
    setShowPlans(false);
    setShowTunnelSettings(false);
    setShowStealthSettings(false);
    setShowShieldSettings(false);
    setShowNetworkMap(false);
    setShowHelp(false);
  }, []);

  const persistHistory = useCallback((next: ConnectionHistoryStore) => {
    historyStoreRef.current = next;
    setHistoryStore(next);
    if (capabilities.os !== "linux") return;
    void invoke("connection_history_save", { store: next, nowMs: Date.now() }).catch(() => {
      setHistoryError(connectionHistoryCopy(getBillingLang()).saveError);
    });
  }, [capabilities.os]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    let cancelled = false;
    void invoke<ConnectionHistoryStore>("connection_history_load")
      .then((loaded) => {
        if (cancelled) return;
        const { store: recovered, changed } = closeOpenSessionOnStartup(loaded, Date.now());
        historyStoreRef.current = recovered;
        setHistoryStore(recovered);
        if (changed) {
          void invoke("connection_history_save", { store: recovered, nowMs: Date.now() }).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [capabilities.os]);

  const persistTrustedWifi = useCallback((next: TrustedWifiStore) => {
    trustedWifiStoreRef.current = next;
    setTrustedWifiStore(next);
    if (capabilities.os !== "linux") return;
    void invoke("trusted_wifi_save", { store: next }).catch(() => {
      setTrustedWifiError(trustedWifiCopy(getBillingLang()).saveError);
    });
  }, [capabilities.os]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    let cancelled = false;
    void invoke<TrustedWifiStore>("trusted_wifi_load")
      .then((loaded) => {
        if (cancelled) return;
        const withSalt = ensureWifiSalt(loaded);
        trustedWifiStoreRef.current = withSalt;
        setTrustedWifiStore(withSalt);
        if (!loaded.salt) {
          void invoke("trusted_wifi_save", { store: withSalt }).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [capabilities.os]);

  // Poll NetworkManager for Wi-Fi joins. Decision path never calls connect.
  useEffect(() => {
    if (capabilities.os !== "linux") return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      const store = trustedWifiStoreRef.current;
      if (!store.enabled) return;
      const ssid = await invoke<string>("current_wifi_ssid").catch(() => "");
      const { decision, hash } = await decideWifiReminder({
        enabled: store.enabled,
        vpnConnected: connectedRef.current,
        ssid: ssid || null,
        trustedHashes: store.trusted,
        salt: store.salt,
        lastShownHash: lastWifiHashRef.current,
      });
      if (decision !== "SHOW" || !hash || !ssid) return;
      lastWifiHashRef.current = hash;
      pendingTrustSsidRef.current = ssid;
      setPendingTrustSsid(ssid);
      const copy = trustedWifiCopy(getBillingLang());
      const ok = await sendShieldNotification(copy.notifTitle, copy.notifBody);
      if (!ok) setTrustedWifiPermissionDenied(true);
      else setTrustedWifiPermissionDenied(false);
    };
    void tick();
    const id = window.setInterval(() => { void tick(); }, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [capabilities.os]);

  // Reset "already shown" when SSID changes away
  useEffect(() => {
    if (capabilities.os !== "linux") return;
    const id = window.setInterval(() => {
      void invoke<string>("current_wifi_ssid")
        .then((ssid) => {
          if (!ssid) {
            lastWifiHashRef.current = null;
            pendingTrustSsidRef.current = null;
            setPendingTrustSsid(null);
          }
        })
        .catch(() => undefined);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [capabilities.os]);

  const handleToggleTrustedWifi = useCallback((enabled: boolean) => {
    setTrustedWifiError("");
    const next = ensureWifiSalt({ ...trustedWifiStoreRef.current, enabled });
    persistTrustedWifi(next);
  }, [persistTrustedWifi]);

  const handleRemoveTrustedWifi = useCallback((hash: string) => {
    setTrustedWifiError("");
    persistTrustedWifi(removeTrustedHash(trustedWifiStoreRef.current, hash));
  }, [persistTrustedWifi]);

  const handleClearTrustedWifi = useCallback(() => {
    setTrustedWifiError("");
    persistTrustedWifi(clearTrustedList(trustedWifiStoreRef.current));
  }, [persistTrustedWifi]);

  const handleTrustPendingWifi = useCallback(async () => {
    const ssid = pendingTrustSsidRef.current;
    if (!ssid) return;
    setTrustedWifiError("");
    const next = await trustSsid(trustedWifiStoreRef.current, ssid);
    persistTrustedWifi(next);
  }, [persistTrustedWifi]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    const wasConnected = historyPrevConnectedRef.current;
    if (connected && !wasConnected) {
      historyPrevConnectedRef.current = true;
      const cur = historyStoreRef.current;
      if (cur.enabled) {
        if (!cur.open_session) {
          historySessionMonotonicStartRef.current = performance.now();
        }
        const next = startHistorySession(cur, normalizeMode(transport || stealthModeRef.current), Date.now());
        persistHistory(next);
      }
    } else if (!connected && wasConnected && !reconnecting) {
      historyPrevConnectedRef.current = false;
      const cur = historyStoreRef.current;
      if (cur.open_session) {
        const monoStart = historySessionMonotonicStartRef.current;
        const monoDelta = monoStart !== null ? Math.max(0, performance.now() - monoStart) : undefined;
        historySessionMonotonicStartRef.current = null;
        const reason = userDisconnectedRef.current ? "user" : "lost";
        const next = endHistorySession(cur, reason, Date.now(), monoDelta);
        persistHistory(next);
      }
    }
  }, [capabilities.os, connected, reconnecting, transport, persistHistory]);

  useEffect(() => {
    if (capabilities.os !== "linux" || !connected) return;
    const id = window.setInterval(() => {
      const cur = historyStoreRef.current;
      if (!cur.enabled || !cur.open_session) return;
      const next = touchOpenSession(cur, Date.now());
      persistHistory(next);
    }, 60_000);
    return () => window.clearInterval(id);
  }, [capabilities.os, connected, persistHistory]);

  const handleToggleConnectionHistory = useCallback((enabled: boolean, alsoDelete: boolean) => {
    setHistoryError("");
    const cur = historyStoreRef.current;
    let next: ConnectionHistoryStore = { ...cur, enabled };
    if (!enabled) {
      historySessionMonotonicStartRef.current = null;
      next = alsoDelete ? emptyHistoryStore(false) : { ...next, open_session: null };
    } else if (connectedRef.current) {
      historySessionMonotonicStartRef.current = performance.now();
      next = startHistorySession(next, normalizeMode(transport || stealthModeRef.current), Date.now());
    }
    persistHistory(next);
  }, [persistHistory, transport]);

  const handleDeleteConnectionHistory = useCallback(() => {
    setHistoryError("");
    const cur = historyStoreRef.current;
    const next = clearHistory(cur);
    historyStoreRef.current = next;
    setHistoryStore(next);
    historySessionMonotonicStartRef.current = null;
    if (capabilities.os !== "linux") return;
    void invoke<ConnectionHistoryStore>("connection_history_clear", { enabled: cur.enabled }).catch(() => {
      setHistoryError(connectionHistoryCopy(getBillingLang()).saveError);
    });
  }, [capabilities.os]);
  const openHelp = useCallback(() => {
    setShowSettings(false);
    setShowHelp(true);
    setShowPlans(false);
    setShowTunnelSettings(false);
    setShowStealthSettings(false);
    setShowShieldSettings(false);
    setShowNetworkMap(false);
  }, []);

  const openAccount = useCallback(() => {
    setShowSettings(false);
    setShowHelp(false);
    setShowConnectionHistory(false);
    setShowTrustedWifi(false);
    setShowPlans(true);
    setShowTunnelSettings(false);
    setShowStealthSettings(false);
    setShowShieldSettings(false);
    setShowCancelConfirmation(false);
    setBillingError("");
    refreshBillingStatus().catch((err) => setBillingError(billingErrorMessage(err, "status")));
  }, [refreshBillingStatus]);

  // B9: MoonPay checkout opens in the system browser through the Tauri opener
  // plugin. The in-app frame stays BTCPay-only. Only the exact prefix
  // https://moonpay.hel.io/charge/ is opened; anything else shows a plain sentence.
  const startStablecoinCheckout = useCallback(async (choice: PaymentChoice) => {
    setCheckoutMethod("moonpay");
    setBillingBusy(true);
    setBillingError("");
    try {
      const response = await fetchWithAuth(AUTH_API + "/api/v1/billing/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "premium",
          ...subscribeFieldsForChoice(choice),
          plan_id: selectedPlan,
          return_target: "desktop",
        }),
      });
      const data = await readBillingJson<{ checkout_url?: string }>(response, "checkout");
      if (!isAllowedStablecoinCheckoutUrl(data.checkout_url)) {
        setBillingError(bt("checkout_not_opened"));
        return;
      }
      try {
        await invoke("plugin:opener|open_url", { url: data.checkout_url });
      } catch {
        setBillingError(bt("checkout_not_opened"));
        return;
      }
      setStablecoinCheckoutOpen(true);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        expireAndReturnToSignIn();
        return;
      }
      const message = billingErrorMessage(err, "checkout");
      setBillingError(message === bt("checkout_fallback") ? bt("stablecoin_checkout_failed") : message);
    } finally {
      setBillingBusy(false);
      setCheckoutMethod(null);
    }
  }, [selectedPlan, expireAndReturnToSignIn]);

  const startCheckout = useCallback(async () => {
    if (billingBusy || checkoutMethod) return;
    const choice = resolvePaymentChoice(paymentChoice, paymentChoicesFromMethods(paymentMethods));
    if (choice === "usdc" || choice === "usdt") {
      await startStablecoinCheckout(choice);
      return;
    }
    setCheckoutMethod("btcpay");
    setBillingBusy(true);
    setBillingError("");
    try {
      const response = await fetchWithAuth(`${AUTH_API}/api/v1/billing/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "premium",
          payment_method: "btcpay",
          plan_id: selectedPlan,
          return_target: "desktop",
        }),
      });
      const data = await readBillingJson<{ checkout_url?: string }>(response, "checkout");
      if (!isAllowedBtcpayCheckoutUrl(data.checkout_url)) {
        throw new Error("The billing server returned an invalid checkout.");
      }
      setCheckoutUrl(data.checkout_url!);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        expireAndReturnToSignIn();
        return;
      }
      setBillingError(billingErrorMessage(err, "checkout"));
    } finally {
      setBillingBusy(false);
      setCheckoutMethod(null);
    }
  }, [billingBusy, checkoutMethod, selectedPlan, expireAndReturnToSignIn, paymentChoice, paymentMethods]);

  const cancelSubscription = useCallback(async () => {
    if (billingBusy) return;
    setBillingBusy(true);
    setBillingError("");
    try {
      const response = await fetchWithAuth(`${AUTH_API}/api/v1/billing/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      await readBillingJson<unknown>(response, "cancel");
      await refreshBillingStatus();
      setShowCancelConfirmation(false);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        expireAndReturnToSignIn();
        return;
      }
      setBillingError(billingErrorMessage(err, "cancel"));
    } finally {
      setBillingBusy(false);
    }
  }, [billingBusy, refreshBillingStatus, expireAndReturnToSignIn]);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);
  clearReconnectTimerRef.current = clearReconnectTimer;

  const deletePeer = useCallback(async (id: string, recovery = false, budgetMs = RECOVERY_REQUEST_MS) => {
    if (!id) return;
    if (recovery) {
      try {
        // Cleanup never signs the user out.
        await fetchRecovery(`${AUTH_API}/api/v1/wg/peers/${id}`, { method: "DELETE" }, budgetMs, { background: true });
      } catch {
        // best effort cleanup
      }
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    try {
      // Disconnect cleanup is best effort and must never sign the user out.
      await fetchWithAuth(`${AUTH_API}/api/v1/wg/peers/${id}`, {
        method: "DELETE",
        signal: controller.signal,
      }, { background: true });
    } catch {
      // best effort cleanup
    } finally {
      window.clearTimeout(timeout);
    }
  }, []);

  const noteConnectTap = useCallback(() => {
    setServiceAttention((count) => count + 1);
    setServiceTapNoted(true);
  }, []);

  /**
   * `userTap` is true only for a Connect the person asked for (the circle, the
   * keyboard, the tray). Background reconnects never say "You tapped Connect".
   */
  const blockIfServiceDown = useCallback(async (userTap = false): Promise<boolean> => {
    if (capabilities.os !== "windows") return false;
    // The last poll already saw the service down: answer the tap now instead of
    // after the check, which can take most of a second when the pipe is dead.
    const earlyNote = userTap && serviceDegradedRef.current;
    if (earlyNote) noteConnectTap();
    let raw = "ok";
    try {
      raw = await invoke<string>("service_health");
    } catch {
      raw = "ok";
    }
    const reading = parseServiceReading(raw);
    if (reading === "ok") {
      if (earlyNote) setServiceTapNoted(false);
      return false;
    }
    if (userTap && !earlyNote) noteConnectTap();
    const view = pinServiceHealth(
      serviceTrackRef.current,
      reading,
      Date.now(),
      connectedRef.current || serviceTrackRef.current.heldFromProtected,
    );
    serviceTrackRef.current = view.track;
    serviceDegradedRef.current = true;
    setServiceDegraded(true);
    setServiceCard(view.card);
    return true;
  }, [capabilities.os, noteConnectTap]);

  const blockIfServiceDownRef = useRef(blockIfServiceDown);
  blockIfServiceDownRef.current = blockIfServiceDown;

  const connectVpn = useCallback(async (opts?: { isReconnect?: boolean; recover?: boolean }): Promise<boolean> => {
    if (connectingRef.current) return false;
    if (connectedRef.current && !opts?.isReconnect) return false;
    // No billing call until the background service is actually answering.
    if (await blockIfServiceDown(!opts?.isReconnect)) return false;

    const recover = opts?.recover === true;
    const choice: StealthChoice = capabilities.stealth ? stealthModeRef.current : "udp";
    const wantedStealth = choice === "stealth";
    if (!recover) showStatus("", false);
    const generation = recover ? recoveryGenerationRef.current + 1 : recoveryGenerationRef.current;
    const startedAt = Date.now();
    const budgetLeft = () => CONNECT_TIMEOUT_MS - (Date.now() - startedAt);
    const recoveryOwned = () => recover && recoveryGenerationRef.current === generation;
    const helperSeconds = () => Math.max(1, Math.min(8, Math.floor(budgetLeft() / 1000)));
    if (recover) {
      recoveryGenerationRef.current = generation;
      recoveryActiveRef.current = true;
      recoveryAttemptRef.current = true;
      recoveryGaveUpRef.current = false;
    }
    connectEpochRef.current += 1;
    connectingRef.current = true;
    setConnecting(true);
    setTransport(choice === "stealth" ? "stealth" : "");
    connectPeerRef.current = "";

    let createdPeerId = "";
    let triedStealth = choice === "stealth";
    let usedStealth = false;
    try {
      if (recover) {
        if (!recoveryOwned() || budgetLeft() < 1000) return false;
        const opened = await invoke<ConnectResult>("recovery_open", { timeoutSecs: helperSeconds() });
        if (!recoveryOwned()) {
          await invoke<ConnectResult>("recovery_close", { releaseLock: false }).catch(() => undefined);
          return false;
        }
        if (!opened.success || budgetLeft() < 1000) return false;
      }
      // Drop any previous peer before registering a new one (reconnect + stale sessions).
      const priorPeer = peerIdRef.current;
      if (priorPeer) {
        if (recover && (!recoveryOwned() || budgetLeft() < 1000)) return false;
        await deletePeer(priorPeer, recover, budgetLeft());
        if (peerIdRef.current === priorPeer) {
          setPeerId("");
        }
      }

      if (choice === "stealth" && !capabilities.stealth) {
        throw new Error("Stealth mode is Linux-only in this build. Choose UDP only to connect with Direct UDP.");
      }

      if (recover && (!recoveryOwned() || budgetLeft() < 1000)) return false;
      const billingResponse = await (recover ? fetchRecovery(`${AUTH_API}/api/v1/billing/status`, {}, budgetLeft()) : fetchWithAuth(`${AUTH_API}/api/v1/billing/status`));
      const billing = await readBillingJson<BillingStatus>(billingResponse, "status");
      if (!billingResponse.ok || !billing.is_premium) {
        setSubscriptionActive(false);
        setSubscriptionChecked(true);
        throw new Error("An active subscription is required. Open Account to subscribe.");
      }
      setSubscriptionActive(true);
      setSubscriptionChecked(true);
      if (user) writeCachedBillingStatus(user.account_id, billing);

      const available = await invoke<boolean>("wireguard_available");
      if (!available) {
        if (capabilities.os === "windows") {
          const blocked = await blockIfServiceDown(!opts?.isReconnect);
          if (!blocked) {
            if (!opts?.isReconnect) noteConnectTap();
            const view = pinServiceHealth(
              serviceTrackRef.current,
              "unresponsive",
              Date.now(),
              connectedRef.current || serviceTrackRef.current.heldFromProtected,
            );
            serviceTrackRef.current = view.track;
            serviceDegradedRef.current = true;
            setServiceDegraded(true);
            setServiceCard(view.card);
          }
          return false;
        }
        throw new Error(unavailableTunnelMessage(capabilities.os));
      }

      const keys = await invoke<KeyPair>("generate_wg_keys");
      const deviceId = getOrCreateDeviceId();
      const metadata = await deviceMetadataForPeer();
      if (recover && (!recoveryOwned() || budgetLeft() < 1000)) return false;
      const peerInit: RequestInit = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          public_key: keys.public_key,
          device_id: deviceId,
          device_platform: metadata.device_platform,
          device_model: metadata.device_model,
          device_os_version: metadata.device_os_version,
          client_version: metadata.client_version,
          ...shieldRequest(shieldFlagsForConnect()),
        }),
      };
      const res = recover
        ? await fetchRecovery(`${AUTH_API}/api/v1/wg/peers`, peerInit, budgetLeft())
        : await fetchWithAuth(`${AUTH_API}/api/v1/wg/peers`, peerInit);
      const peer = await readApiJson<PeerResponse & { code?: string }>(res);
      if (!res.ok) {
        if (peer.code?.startsWith("plan_device_limit")) {
          throw new Error(safeErrorText(peer.error, "Device limit reached. Disconnect another device or upgrade your plan."));
        }
        throw new Error(safeErrorText(peer.error, "Couldn't set up a VPN connection on the server. Please try again."));
      }
      createdPeerId = peer.peer_id;
      connectPeerRef.current = peer.peer_id;
      // The new peer was created with the stored Shield policy.
      setShieldSyncPending(false);

      const allowedRaw = peer.client_allowed_ips || peer.allowed_ips || ["0.0.0.0/0", "::/0"];
      const allowed = applyExcludeLan(allowedRaw, excludeLanRef.current);
      const stealthUsable = capabilities.stealth && !!peer.stealth_available && !!peer.stealth_endpoint && !!peer.stealth_path_prefix;
      if (choice === "stealth" && !stealthUsable) {
        throw new Error("Stealth is not available on the VPN node yet. Choose UDP only or try again later.");
      }
      const gatewayDns = (peer.dns_server || "").trim();
      if (!gatewayDns) {
        throw new Error("Server did not provide a DNS gateway; connect aborted to avoid unfiltered public DNS.");
      }
      const useStealth = transportsForChoice(choice)[0] === true;
      if (useStealth) triedStealth = true;
      setDiagEndpoint(choosePublicEndpoint(
        peer.server_endpoint || "",
        peer.server_endpoint_wan || "",
        useStealth ? peer.stealth_endpoint || "" : "",
        useStealth ? "stealth" : "udp",
      ));
      if (recover && (!recoveryOwned() || budgetLeft() < 1000)) return false;
      const result = await invoke<ConnectResult>(recover ? "recover_wireguard" : "connect_wireguard", {
        ...(recover ? { timeoutSecs: helperSeconds() } : {}),
        config: {
          private_key: keys.private_key,
          address: tunnelAddress(peer.assigned_ip),
          dns: gatewayDns,
          server_public_key: peer.server_public_key,
          endpoint: peer.server_endpoint,
          endpoint_lan: peer.server_endpoint_lan || "",
          endpoint_wan: peer.server_endpoint_wan || "",
          allowed_ips: allowed,
          peer_id: peer.peer_id,
          preshared_key: peer.preshared_key || "",
          stealth_endpoint: useStealth ? peer.stealth_endpoint || "" : "",
          stealth_path_prefix: useStealth ? peer.stealth_path_prefix || "" : "",
        },
      });
      if (recover && !recoveryOwned()) {
        await invoke<ConnectResult>("recovery_close", { releaseLock: false }).catch(() => undefined);
        return false;
      }
      if (!result.success) throw new Error(result.message || "WireGuard connection failed");
      connectEpochRef.current += 1;
      usedStealth = useStealth;
      setTransport(usedStealth ? "stealth" : "udp");

      connectPeerRef.current = "";
      userDisconnectedRef.current = false;
      hadGoodHandshakeRef.current = false;
      hadInterfaceUpRef.current = false;
      reconnectAttemptRef.current = 0;
      if (!recover) {
        peerGoneLatchedRef.current = false;
      }
      setConnected(true);
      setTunnelMode("wireguard");
      setPeerId(peer.peer_id);
      setReconnectToApply(false);
      setStatusSticky(false);
      setStatusMsg("");
      setWgStats(null);
      setDnsBlockedCount(null);
      setDnsBlockedBaseline(null);
      setDnsGateway(gatewayDns);
      return true;
    } catch (err) {
      connectPeerRef.current = "";
      if (!recover) setTransport("");
      if (createdPeerId) {
        await deletePeer(createdPeerId, recover, budgetLeft());
      }
      if (err instanceof SessionExpiredError) {
        expireAndReturnToSignIn();
        return false;
      }
      if (recover) return false;
      const message = formatConnectError(err, wantedStealth || triedStealth);
      showStatus(message, isStickyStatusMessage(message));
      return false;
    } finally {
      if (recover) {
        if (recoveryGenerationRef.current === generation) {
          recoveryGenerationRef.current += 1;
          await invoke<ConnectResult>("recovery_close", { releaseLock: true }).catch(() => undefined);
        }
        recoveryActiveRef.current = false;
        recoveryAttemptRef.current = false;
      }
      const applyStealth = pendingStealthApplyRef.current;
      pendingStealthApplyRef.current = false;
      connectingRef.current = false;
      setConnecting(false);
      if (applyStealth && stealthModeRef.current === "stealth" && !usedStealth && !userDisconnectedRef.current) {
        window.setTimeout(() => {
          void connectVpn({ isReconnect: true, recover: recover || (capabilities.killSwitch && connectedRef.current) });
        }, 0);
      }
    }
  }, [user, deletePeer, capabilities.stealth, capabilities.killSwitch, capabilities.os, showStatus, expireAndReturnToSignIn, blockIfServiceDown, noteConnectTap]);

  const connectInFlightRef = useRef(false);
  const connectEpochRef = useRef(0);
  const handleConnect = useCallback(async () => {
    if (connectInFlightRef.current || connectingRef.current) {
      // A second tap while the first check runs still gets an answer.
      if (capabilities.os === "windows" && serviceDegradedRef.current) noteConnectTap();
      return;
    }
    connectInFlightRef.current = true;
    try {
      if (await blockIfServiceDown(true)) {
        clearReconnectTimer();
        reconnectingRef.current = false;
        setReconnecting(false);
        return;
      }
      userDisconnectedRef.current = false;
      clearReconnectTimer();
      reconnectingRef.current = false;
      setReconnecting(false);
      setStatusSticky(false);
      recoveryGaveUpRef.current = false;
      peerGoneLatchedRef.current = peerGoneLatchHeld(peerGoneLatchedRef.current, false, true);
      if (capabilities.killSwitch) {
        await invoke<ConnectResult>("recovery_close", { releaseLock: false }).catch(() => undefined);
      }
      if (releaseBeforeConnect(capabilities.os, connectedRef.current)) {
        // A tunnel this window does not own (left by a reinstall) would take
        // the new handshake and every route once the server revokes its key.
        await invoke<boolean>("release_stale_session").catch(() => false);
      }
      await connectVpn();
    } finally {
      connectInFlightRef.current = false;
    }
  }, [clearReconnectTimer, connectVpn, capabilities.killSwitch, capabilities.os, blockIfServiceDown, noteConnectTap]);
  handleConnectRef.current = handleConnect;

  const disconnectInFlightRef = useRef(false);
  const handleDisconnect = useCallback(async () => {
    if (disconnectInFlightRef.current) return;
    disconnectInFlightRef.current = true;
    try {
    userDisconnectedRef.current = true;
    clearReconnectTimer();
    reconnectingRef.current = false;
    setReconnecting(false);
    setStatusMsg("Disconnecting…");
    connectPeerRef.current = "";
    const clearUi = () => {
      setConnected(false);
      setTunnelMode("");
      setTransport("");
      setPeerId("");
      setWgStats(null);
      setDnsBlockedCount(null);
      setDnsBlockedBaseline(null);
      setDnsGateway(null);
      setReconnectToApply(false);
      hadGoodHandshakeRef.current = false;
      hadInterfaceUpRef.current = false;
      peerGoneLatchedRef.current = false;
    };
    const oldPeer = peerId;
    let teardownFailedMsg = "";
    if (capabilities.killSwitch) {
      await invoke<ConnectResult>("recovery_close", { releaseLock: false }).catch(() => undefined);
    }
    try {
      if (tunnelMode === "wireguard" || peerId) {
        const result = await invoke<ConnectResult>("disconnect_wireguard");
        if (!result.success) {
          teardownFailedMsg = result.message || "kill switch teardown may still be incomplete";
        }
      }
    } catch (err) {
      teardownFailedMsg = err instanceof Error ? err.message : "kill switch teardown may still be incomplete";
    }
    // Always revoke the server peer on intentional disconnect, even when local
    // teardown fails — otherwise the kernel peer lingers until PEER_STALE_AFTER.
    if (oldPeer) {
      try {
        await deletePeer(oldPeer);
      } catch {
        // Peer revoke is best-effort. It must not surface as a home-screen error.
      }
    }
    clearUi();
    setStatusSticky(false);
    setStatusMsg(statusAfterDisconnectFailure(teardownFailedMsg));
    } finally {
      disconnectInFlightRef.current = false;
    }
  }, [tunnelMode, peerId, clearReconnectTimer, deletePeer, capabilities.killSwitch]);
  handleDisconnectRef.current = handleDisconnect;

  // The Windows service can already hold a tunnel when this window opens:
  // after a reinstall, a crash of the window, or its boot resume. Show it as
  // Connected instead of Not connected with a leftover banner.
  const adoptInFlightRef = useRef(false);
  const adoptServiceSession = useCallback(async () => {
    const gate = () => ({
      os: capabilities.os,
      signedIn: !!user,
      connected: connectedRef.current,
      connecting: connectingRef.current || connectInFlightRef.current,
      disconnecting: disconnectInFlightRef.current,
      restoring: restoringRef.current,
    });
    if (adoptInFlightRef.current || !canAskService(gate())) return;
    adoptInFlightRef.current = true;
    try {
      const session = await invoke<AttachedSession>("service_session").catch(() => null);
      if (!session || !shouldAdoptSession(session, gate())) return;
      connectedRef.current = true;
      userDisconnectedRef.current = false;
      hadGoodHandshakeRef.current = false;
      hadInterfaceUpRef.current = false;
      reconnectAttemptRef.current = 0;
      peerGoneLatchedRef.current = false;
      setKillSwitchLeftover(false);
      setConnected(true);
      setTunnelMode("wireguard");
      setTransport(adoptedTransport(session));
      setPeerId(session.peer_id);
      setReconnectToApply(false);
      setStatusSticky(false);
      setStatusMsg("");
      setWgStats(null);
      setDnsBlockedCount(null);
      setDnsBlockedBaseline(null);
      setDnsGateway(session.dns);
    } finally {
      adoptInFlightRef.current = false;
    }
  }, [capabilities.os, user]);

  useEffect(() => {
    if (capabilities.os !== "windows" || !user || connected) return;
    void adoptServiceSession();
    const timer = window.setInterval(() => { void adoptServiceSession(); }, ADOPT_POLL_MS);
    return () => window.clearInterval(timer);
  }, [capabilities.os, user, connected, adoptServiceSession]);

  // The window reads the service even on the sign-in screen. A kill switch
  // left up while the service is down blocks the network before anyone can
  // sign in, and Restore internet has to be on that screen too.
  useEffect(() => {
    if (capabilities.os !== "windows") return;
    let cancel = false;
    const tick = async () => {
      let raw = "ok";
      try {
        raw = await invoke<string>("service_health");
      } catch {
        raw = "ok";
      }
      if (cancel) return;
      const reading = parseServiceReading(raw);
      const view = advanceServiceHealth(
        serviceTrackRef.current,
        reading,
        Date.now(),
        connectedRef.current || serviceTrackRef.current.heldFromProtected,
      );
      serviceTrackRef.current = view.track;
      serviceDegradedRef.current = view.degraded;
      setServiceDegraded(view.degraded);
      setServiceCard(view.card);
      if (!view.degraded) {
        setServiceFollowup(null);
        setServiceInternetCleared(false);
        setServiceAttention(0);
        setServiceTapNoted(false);
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, SERVICE_POLL_MS);
    return () => {
      cancel = true;
      window.clearInterval(timer);
    };
  }, [capabilities.os]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    let cancelled = false;
    void invoke<DataUsageStore>("data_usage_load")
      .then((loaded) => {
        if (cancelled) return;
        const rolled = rolloverUsageStore(loaded, new Date());
        dataUsageRef.current = rolled;
        setDataUsage(rolled);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [capabilities.os]);

  useEffect(() => {
    if (capabilities.os !== "linux" || !wgStats) {
      if (!connected) dataUsageBaselineRef.current = null;
      return;
    }
    const now = new Date();
    const { store: next, baseline, changed } = recordUsageSample(
      dataUsageRef.current,
      dataUsageBaselineRef.current,
      { rx: wgStats.rx_bytes, tx: wgStats.tx_bytes },
      now,
    );
    dataUsageBaselineRef.current = baseline;
    if (changed) {
      dataUsageRef.current = next;
      setDataUsage(next);
      const nowMs = Date.now();
      if (nowMs - dataUsageLastSaveRef.current >= 10_000) {
        dataUsageLastSaveRef.current = nowMs;
        void invoke("data_usage_save", { store: next }).catch(() => undefined);
      }
    }
  }, [capabilities.os, connected, wgStats]);

  useEffect(() => {
    if (capabilities.os !== "linux" || connected) return;
    void invoke("data_usage_save", { store: dataUsageRef.current }).catch(() => undefined);
  }, [capabilities.os, connected]);

  const handleResetDataUsage = useCallback(() => {
    setDataUsageError("");
    const now = new Date();
    const empty = emptyUsageStore(now);
    dataUsageRef.current = empty;
    setDataUsage(empty);
    if (wgStats) {
      dataUsageBaselineRef.current = { rx: wgStats.rx_bytes, tx: wgStats.tx_bytes };
    }
    if (capabilities.os !== "linux") return;
    void invoke<DataUsageStore>("data_usage_reset", {
      dayKey: localDayKey(now),
      monthKey: localMonthKey(now),
    }).catch(() => {
      setDataUsageError(dataUsageCopy(getBillingLang()).saveError);
    });
  }, [capabilities.os, wgStats]);

  useEffect(() => {
    if (capabilities.os !== "windows") return;
    void invoke<boolean>("autostart_enabled").then(setStartWithWindows).catch(() => setStartWithWindows(false));
  }, [capabilities.os]);

  useEffect(() => {
    if (capabilities.os !== "windows") return;
    void invoke("set_session_resident", { connected }).catch(() => undefined);
  }, [capabilities.os, connected]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    const mode = transport === "stealth" ? "stealth" : "direct";
    void invoke("linux_control_set_snapshot", {
      connected,
      mode,
      server: "Paraguay",
      signedIn: Boolean(user),
    }).catch(() => undefined);
  }, [capabilities.os, connected, transport, user]);

  // CLI pending actions: perform the same path as a button click.
  useEffect(() => {
    if (capabilities.os !== "linux") return;
    const id = window.setInterval(() => {
      void invoke<string | null>("linux_control_take_pending")
        .then((action) => {
          if (!action) return;
          if (action === "connect") void handleConnectRef.current();
          else if (action === "disconnect") void handleDisconnectRef.current();
          // "mode" is applied via the status/mode request path in the control server
          // and mirrored into the snapshot; Stealth choice still lives in-app settings.
        })
        .catch(() => undefined);
    }, 750);
    return () => window.clearInterval(id);
  }, [capabilities.os]);

  // The tray item says Connect, not Disconnect, while the service is down
  // after Protected. Closing to the tray still follows `connected` only.
  const serviceHeld = serviceHeldFromProtected(serviceCard);
  useEffect(() => {
    if (capabilities.os !== "windows") return;
    void invoke("set_tray_service_hold", { held: serviceHeld }).catch(() => undefined);
  }, [capabilities.os, serviceHeld]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    const syncTray = () => {
      const mode = transport === "stealth" ? "stealth" : "direct";
      void invoke("set_linux_tray_state", { connected, mode, lang: getBillingLang() }).catch(() => undefined);
    };
    syncTray();
    const unsub = subscribeBillingLang(syncTray);
    return () => { unsub(); };
  }, [capabilities.os, connected, transport]);

  useEffect(() => {
    if (capabilities.os !== "linux") return;
    let unlisten: (() => void) | undefined;
    let cancel = false;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const stop = await listen("tray-quit", async () => {
        if (connectedRef.current || connectingRef.current) {
          await handleDisconnectRef.current().catch(() => undefined);
        }
        void invoke("linux_tray_finish_quit").catch(() => undefined);
      });
      if (cancel) stop();
      else unlisten = stop;
    });
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [capabilities.os]);

  useEffect(() => {
    if (capabilities.os !== "windows" && capabilities.os !== "linux") return;
    let unlisten: (() => void) | undefined;
    let cancel = false;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const stop = await listen("tray-toggle", () => {
        // Decided here, at click time, never from the menu label: the service
        // can come back while the menu is open.
        const action = trayToggleAction(connectedRef.current, serviceHeldRef.current);
        if (action === "service-feedback") {
          // Same path as the circle. Whatever it answers, nothing else runs:
          // no connect, no disconnect, no change of Direct or Stealth.
          void blockIfServiceDownRef.current(true);
          return;
        }
        if (action === "disconnect") void handleDisconnectRef.current();
        else void handleConnectRef.current();
      });
      if (cancel) stop();
      else unlisten = stop;
    });
    return () => {
      cancel = true;
      unlisten?.();
    };
  }, [capabilities.os]);

  const toggleAutostart = useCallback(async () => {
    const next = !startWithWindows;
    const ok = await invoke<boolean>("set_autostart", { enabled: next }).catch(() => false);
    if (ok) setStartWithWindows(next);
    else setStatusMsg("Couldn't change start-up. Try again.");
  }, [startWithWindows]);

  const attemptReconnect = useCallback(async (opts?: { once?: boolean }) => {
    if (reconnectingRef.current) return;
    if (userDisconnectedRef.current || !subscriptionActiveRef.current) return;
    if (connectingRef.current) return;
    if (await blockIfServiceDown()) return;

    const once = opts?.once === true;
    reconnectingRef.current = true;
    setReconnecting(true);
    setStatusMsg("Reconnecting…");

    const attempt = reconnectAttemptRef.current;
    const delay = once ? 0 : RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)];

    clearReconnectTimer();
    reconnectTimerRef.current = window.setTimeout(async () => {
      reconnectTimerRef.current = null;
      if (userDisconnectedRef.current || !subscriptionActiveRef.current) {
        reconnectingRef.current = false;
        setReconnecting(false);
        return;
      }

      if (await blockIfServiceDown()) {
        reconnectingRef.current = false;
        setReconnecting(false);
        setStatusMsg((current) => (/^reconnecting/i.test(current) ? "" : current));
        return;
      }
      let ok = false;
      if (capabilities.killSwitch) {
        ok = await connectVpn({ isReconnect: true, recover: true });
      } else {
        const oldPeer = peerIdRef.current;
        await invoke<ConnectResult>("disconnect_wireguard", { soft: true }).catch(() => undefined);
        setConnected(false);
        setTunnelMode("");
        setTransport("");
        setPeerId("");
        setWgStats(null);
        hadGoodHandshakeRef.current = false;
        hadInterfaceUpRef.current = false;
        if (oldPeer) await deletePeer(oldPeer);
        ok = await connectVpn({ isReconnect: true });
      }
      if (ok) {
        reconnectAttemptRef.current = 0;
        reconnectingRef.current = false;
        setReconnecting(false);
        setStatusSticky(false);
        setStatusMsg("");
      } else if (once || recoveryGaveUpRef.current || (capabilities.killSwitch && recoveryRetryAction(attempt) === "stop")) {
        reconnectingRef.current = false;
        setReconnecting(false);
        setStatusSticky(true);
        setStatusMsg("Tap to reconnect");
      } else {
        reconnectAttemptRef.current = Math.min(attempt + 1, RECONNECT_BACKOFF_MS.length - 1);
        reconnectingRef.current = false;
        if (!userDisconnectedRef.current && subscriptionActiveRef.current) {
          setStatusMsg("Reconnecting…");
          void attemptReconnect();
        } else {
          setReconnecting(false);
        }
      }
    }, delay);
  }, [clearReconnectTimer, connectVpn, deletePeer, capabilities.killSwitch, blockIfServiceDown]);
  attemptReconnectRef.current = attemptReconnect;

  useEffect(() => {
    blockedDismissedRef.current = blockedDismissed;
  }, [blockedDismissed]);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  useEffect(() => {
    if (connecting || reconnecting) {
      blockedAttemptRef.current = Date.now();
      blockedClockRef.current = initialBlockedClock();
    }
  }, [connecting, reconnecting]);

  useEffect(() => {
    const session = connecting || reconnecting || connected;
    if (!session) {
      blockedClockRef.current = initialBlockedClock();
      setBlockedStep({ visible: false, offerStealth: false, suggestOtherNetwork: false });
      setBlockedDismissed(false);
      return;
    }
    const tick = () => {
      const now = Date.now();
      const last = wgStats?.last_handshake_sec ?? 0;
      const handshakeMs = last > 0 ? last * 1000 : 0;
      const age = last > 0 ? Math.max(0, Math.floor(now / 1000) - last) : Number.POSITIVE_INFINITY;
      const handshakeOk = last > 0 && age <= HANDSHAKE_HEALTHY_SEC;
      const reading = {
        nowMs: now,
        connecting,
        reconnecting,
        connected,
        handshakeOk,
        handshakeMs,
        attemptStartedMs: blockedAttemptRef.current,
        rxBytes: wgStats?.rx_bytes ?? 0,
        networkValidated: online,
        alreadyStealth: stealthMode === "stealth" || transport === "stealth",
        dismissed: blockedDismissedRef.current,
        serviceSessionGone: wgStats?.service_session_gone === true,
        clock: blockedClockRef.current,
      };
      const step = advanceBlocked(reading);
      blockedClockRef.current = step.clock;
      setBlockedStep({
        visible: step.visible,
        offerStealth: step.offerStealth,
        suggestOtherNetwork: step.suggestOtherNetwork,
      });
      if (handshakeSucceeded(reading)) setBlockedDismissed(false);
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [connecting, reconnecting, connected, wgStats, online, stealthMode, transport]);

  // Live WireGuard stats + auto-reconnect while connected
  useEffect(() => {
    if (!connected) {
      if (!reconnecting) {
        setWgStats(null);
        setDnsBlockedCount(null);
        setDnsBlockedBaseline(null);
        setDnsGateway(null);
      }
      return;
    }

    let cancelled = false;
    // One poll at a time: a slow service answer must not stack calls.
    let statsInFlight = false;
    let sessionGoneStreak = 0;
    const pollStats = async () => {
      if (statsInFlight) return;
      statsInFlight = true;
      try {
        // The service card owns this moment. Keep the peer and the saved
        // session, and do not explain a dead pipe as a blocked network.
        if (serviceDegradedRef.current) return;
        const stats = await invoke<WgTransferStats>("wireguard_stats");
        if (cancelled) return;
        if (userDisconnectedRef.current || disconnectInFlightRef.current) return;
        // The service can lose the session under a Protected window (it was
        // restarted without its saved session). Then there is no tunnel:
        // stop showing Protected, and show Restore internet if the kill
        // switch still blocks. Never reconnect or change mode here.
        const reconcile = reconcileServiceSession({
          os: capabilities.os,
          sessionGone: stats.service_session_gone === true,
          killSwitchArmed: stats.kill_switch_armed === true,
          goneStreak: sessionGoneStreak,
        });
        sessionGoneStreak = reconcile.streak;
        if (reconcile.action !== "keep") {
          if (connectingRef.current || connectInFlightRef.current) return;
          const oldPeer = peerIdRef.current;
          userDisconnectedRef.current = false;
          reconnectingRef.current = false;
          connectedRef.current = false;
          setReconnecting(false);
          setConnected(false);
          setTunnelMode("");
          setTransport("");
          setPeerId("");
          setWgStats(null);
          hadGoodHandshakeRef.current = false;
          hadInterfaceUpRef.current = false;
          peerGoneLatchedRef.current = false;
          setKillSwitchLeftover(reconcile.action === "leftover");
          setStatusSticky(true);
          setStatusMsg(sessionEndedMessage(reconcile.action));
          if (oldPeer) void deletePeer(oldPeer);
          return;
        }
        const notice = (stats.underlay_notice || "").trim();
        const gaveUp = stats.underlay_gave_up === true;
        const nowSec = Math.floor(Date.now() / 1000);
        const healthy = sessionLooksConnected({
          interfaceUp: stats.interface_up,
          lastHandshakeSec: stats.last_handshake_sec,
          nowSec,
          pathOk: stats.underlay_path_ok !== false,
        });
        const reconnectNotice = underlayNoticeKeepsSession(notice);
        const stalled = stats.stalled === true;
        const keepSession = keepsReconnectingView({
          healthy,
          stalled,
          underlayReconnecting: stats.underlay_reconnecting === true,
          noticeKeepsSession: reconnectNotice,
        });
        if (healthy && !gaveUp && !stalled) {
          if (reconnectingRef.current) {
            reconnectingRef.current = false;
            setReconnecting(false);
            setStatusSticky(false);
          }
          setStatusMsg((current) => (/^reconnecting/i.test(current) ? "" : current));
        }
        if (gaveUp || (notice && !reconnectNotice)) {
          const shown = displayStatus(notice || "Tap to reconnect");
          const oldPeer = peerIdRef.current;
          userDisconnectedRef.current = false;
          reconnectingRef.current = false;
          setReconnecting(false);
          setConnected(false);
          setTunnelMode("");
          setTransport("");
          setPeerId("");
          setWgStats(null);
          hadGoodHandshakeRef.current = false;
          hadInterfaceUpRef.current = false;
          peerGoneLatchedRef.current = false;
          if (/restore internet/i.test(shown)) setKillSwitchLeftover(true);
          setStatusSticky(true);
          setStatusMsg(shown);
          if (oldPeer) void deletePeer(oldPeer);
          return;
        }
        if (keepSession) {
          userDisconnectedRef.current = false;
          reconnectingRef.current = true;
          setReconnecting(true);
          setStatusSticky(false);
          // The service may explain a long reconnect in plain words; it
          // always starts with "Reconnecting".
          setStatusMsg(reconnectNotice ? displayStatus(notice) : "Reconnecting…");
          setWgStats(stats);
          return;
        }
        if (reconnectingRef.current) {
          reconnectingRef.current = false;
          setReconnecting(false);
          setStatusSticky(false);
          setStatusMsg((current) => (/^reconnecting/i.test(current) ? "" : current));
        }
        setWgStats(stats);

        // Soft path adapt and soft reconnect are done only in the backend
        // watcher. Never call elevated recovery from the UI poll — that freezes
        // the app with "veritasvpn is not responding".

        const handshakeAge =
          stats.last_handshake_sec > 0 ? Math.max(0, nowSec - stats.last_handshake_sec) : Number.POSITIVE_INFINITY;

        if (stats.interface_up) {
          hadInterfaceUpRef.current = true;
        }

        if (stats.interface_up && stats.last_handshake_sec > 0 && handshakeAge <= HANDSHAKE_HEALTHY_SEC) {
          hadGoodHandshakeRef.current = true;
        }

        // Network-switch / tunnel flaps are handled by the backend soft-recovery
        // watcher (passwordless). Never call UI hard-reconnect here — that used
        // interactive pkexec for teardown.sh and spammed auth dialogs.
      } catch {
        // ignore transient stats errors
      } finally {
        statsInFlight = false;
      }
    };

    void pollStats();
    const timer = window.setInterval(pollStats, STATS_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connected, reconnecting, deletePeer, capabilities.os]);

  // Poll peers for DNS blocked count of current peer
  useEffect(() => {
    if (!connected || !peerId) {
      setDnsBlockedCount(null);
      setDnsBlockedBaseline(null);
      setShieldBlocks(null);
      setShieldBanner("");
      noticeSeenRef.current = [];
      return;
    }
    let cancelled = false;
    let peerCheckInFlight = false;
    let peersInFlight = false;
    const pollPeers = async () => {
      // One poll at a time. While the tunnel reconnects requests can hang
      // until their timeout; the interval must not pile more on top.
      if (peersInFlight) return;
      peersInFlight = true;
      try {
        await pollPeersOnce();
      } finally {
        peersInFlight = false;
      }
    };
    const pollPeersOnce = async () => {
      try {
        // Background poll: an auth hiccup here never signs the user out.
        const response = await fetchWithAuth(`${AUTH_API}/api/v1/wg/peers`, { timeoutMs: 8000 }, { background: true });
        if (response.ok && !cancelled) {
          const data = await readApiJson<{ peers?: PeerInfo[] }>(response).catch(() => ({} as { peers?: PeerInfo[] }));
          if (!cancelled && Array.isArray(data.peers)) {
            const match = data.peers.find((p) => p.id === peerIdRef.current);
            if (match && typeof match.dns_blocked_count === "number") {
              setDnsBlockedCount(match.dns_blocked_count);
              setDnsBlockedBaseline((prev) => (prev === null ? match.dns_blocked_count! : prev));
            }
            if (match) {
              setShieldBlocks(readBlocks(match.shield_blocks));
              const plan = planShieldNotices({
                incoming: readNotices(match.shield_notices),
                seen: noticeSeenRef.current,
                prefs: readShieldNoticePrefs(),
                flags: shieldFlagsRef.current,
                nowMs: Date.now(),
                lastSentAtMs: noticeSentAtRef.current,
              });
              noticeSeenRef.current = plan.seen;
              noticeSentAtRef.current = plan.lastSentAtMs;
              if (plan.banner) setShieldBanner(plan.banner);
              if (plan.notification) {
                void sendShieldNotification(plan.notification.title, plan.notification.body).then((shown) => {
                  if (!shown && plan.notification) setShieldBanner(plan.notification.body);
                });
              }
            }
          }
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) {
          expireAndReturnToSignIn();
          return;
        }
      }
      if (cancelled || !connectedRef.current || !peerIdRef.current) return;
      if (userDisconnectedRef.current || !subscriptionActiveRef.current) return;
      if (peerCheckInFlight) return;
      peerCheckInFlight = true;
      try {
        let status: number | null = null;
        let networkError = false;
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 4000);
        const pending = fetchWithAuth(`${AUTH_API}/api/v1/wg/peers/${peerIdRef.current}`, {
          signal: controller.signal,
        }, { background: true });
        try {
          const res = await Promise.race([
            pending,
            new Promise<Response>((_, reject) => {
              window.setTimeout(() => reject(new Error("timeout")), 4000);
            }),
          ]);
          status = res.status;
          networkError = false;
        } catch (err) {
          pending.catch((late) => {
            if (late instanceof SessionExpiredError) expireAndReturnToSignIn();
          });
          if (err instanceof SessionExpiredError) {
            expireAndReturnToSignIn();
            return;
          }
          status = 0;
          networkError = true;
        } finally {
          window.clearTimeout(timer);
        }
        if (cancelled || !connectedRef.current) return;
        const kind = classifyPeerCheck(status, networkError);
        const stillLatched = peerGoneLatchHeld(peerGoneLatchedRef.current, kind === "alive", false);
        if (peerGoneLatchedRef.current && !stillLatched) {
          setStatusMsg((current) => (current === "Tap to reconnect" ? "" : current));
        }
        peerGoneLatchedRef.current = stillLatched;
        const action = peerGoneAction(
          kind === "gone",
          reconnectingRef.current || connectingRef.current,
          peerGoneLatchedRef.current,
        );
        if (action === "create") {
          peerGoneLatchedRef.current = true;
          setStatusMsg("Reconnecting…");
          void attemptReconnectRef.current({ once: true });
        } else if (action === "latched" && !reconnectingRef.current && !connectingRef.current) {
          setStatusSticky(true);
          setStatusMsg("Tap to reconnect");
        }
      } finally {
        peerCheckInFlight = false;
      }
    };
    void pollPeers();
    const timer = window.setInterval(pollPeers, PEERS_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connected, peerId, expireAndReturnToSignIn]);

  const dnsBlockedThisSession =
    dnsBlockedCount !== null && dnsBlockedBaseline !== null
      ? Math.max(0, dnsBlockedCount - dnsBlockedBaseline)
      : null;

  const openTunnelSettings = useCallback(() => {
    setShowSettings(false);
    setShowTunnelSettings(true);
    setShowPlans(false);
    setShowStealthSettings(false);
    setShowShieldSettings(false);
    setShowNetworkMap(false);
    setShowHelp(false);
    setShowConnectionHistory(false);
    setShowTrustedWifi(false);
  }, []);

  const openStealthSettings = useCallback(() => {
    setShowSettings(false);
    setShowStealthSettings(true);
    setShowPlans(false);
    setShowTunnelSettings(false);
    setShowShieldSettings(false);
    setShowNetworkMap(false);
    setShowHelp(false);
    setShowConnectionHistory(false);
    setShowTrustedWifi(false);
  }, []);

  const openShieldSettings = useCallback(() => {
    setShowSettings(false);
    setShowShieldSettings(true);
    setShowPlans(false);
    setShowTunnelSettings(false);
    setShowStealthSettings(false);
    setShowNetworkMap(false);
    setShowHelp(false);
    setShowConnectionHistory(false);
    setShowTrustedWifi(false);
  }, []);

  useEffect(() => {
    let stop = () => {};
    let cancelled = false;
    void listenForShieldNotification(() => {
      if (!cancelled) openShieldSettings();
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [openShieldSettings]);

  const syncShieldLive = useCallback(async (target: ShieldFlags, generation: number, rollback: ShieldControlState | null) => {
    const id = peerIdRef.current;
    if (!connectedRef.current || !id) {
      // Saved on this device. Peer create sends it on the next connect.
      setShieldSyncPending(false);
      setShieldControl(readShieldControl());
      return;
    }
    let failed = false;
    let rejected = false;
    try {
      const res = await fetchWithAuth(`${AUTH_API}/api/v1/wg/peers/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(shieldRequest(target)),
      });
      if (!res.ok) {
        failed = true;
        rejected = res.status >= 400 && res.status < 500;
      }
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      failed = true;
    }
    if (generation !== shieldWriteGen.current) return;
    if (failed && rejected && rollback) {
      // The server refused the change: put the previous state back.
      writeShieldControl({ ...rollback, syncPending: false });
      const restored = readShieldControl();
      shieldFlagsRef.current = restored.live;
      setShieldFlags(restored.live);
      setShieldControl(restored);
      setShieldError(shieldControlCopy().updateFailed);
      return;
    }
    // Offline or the server did not answer: keep the saved change and retry later.
    setShieldSyncPending(failed);
    setShieldControl(readShieldControl());
    if (failed) setShieldError(shieldControlCopy().syncPending);
  }, []);

  const applyShieldTransition = useCallback((
    action: (state: ShieldControlState, nowMs: number) => ShieldTransition,
    userInitiated = true,
  ) => {
    const rollback = readShieldControl();
    const t = applyShieldControl(action);
    const generation = ++shieldWriteGen.current;
    shieldFlagsRef.current = t.state.live;
    setShieldFlags(t.state.live);
    setShieldControl(t.state);
    setShieldClockMs(Date.now());
    if (userInitiated) setShieldError("");
    if (!t.changed) return;
    void syncShieldLive(t.state.live, generation, userInitiated ? rollback : null);
  }, [syncShieldLive]);

  const applyShieldFlags = useCallback(async (next: ShieldFlags) => {
    applyShieldTransition((state, now) => setCategories(state, next, now));
  }, [applyShieldTransition]);

  // Pause timer, startup check and retry of a Shield change the server has not received.
  useEffect(() => {
    let cancelled = false;
    let lastRetryAt = 0;
    const tick = () => {
      if (cancelled) return;
      const now = Date.now();
      setShieldClockMs(now);
      const restored = reconcileShieldExpiry(now);
      const state = readShieldControl();
      if (restored) {
        shieldFlagsRef.current = state.live;
        setShieldFlags(state.live);
      }
      setShieldControl((prev) => (JSON.stringify(prev) === JSON.stringify(state) ? prev : state));
      if (state.syncPending) {
        if (connectedRef.current && peerIdRef.current && !shieldSyncInFlight.current && now - lastRetryAt >= 15_000) {
          lastRetryAt = now;
          shieldSyncInFlight.current = true;
          const generation = ++shieldWriteGen.current;
          void syncShieldLive(state.live, generation, null).finally(() => { shieldSyncInFlight.current = false; });
        }
        // While disconnected the pending flag stays set. It is cleared when a new
        // peer is created with the stored policy, or when a retry PATCH succeeds.
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", tick);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", tick);
    };
  }, [syncShieldLive, connected, peerId]);

  const setExcludeLanValue = useCallback((next: boolean) => {
    if (excludeLan === next) return;
    writeLocalFlag(LS_EXCLUDE_LAN, next);
    setExcludeLan(next);
    setReconnectToApply(true);
  }, [excludeLan]);

  const setStealthChoice = useCallback((next: StealthChoice) => {
    if (!capabilities.stealth || stealthMode === next) return;
    writeStealthChoice(next);
    setStealthMode(next);
    setReconnectToApply(true);
  }, [capabilities.stealth, stealthMode]);

  const applyStealthNow = useCallback(() => {
    // The blocked-network card is hidden while the service is down. If it is
    // still tapped, do not switch Direct or Stealth and do not connect.
    if (capabilities.os === "windows" && serviceDegradedRef.current) return;
    const next = modeAfterStealthTap(stealthModeRef.current, true);
    writeStealthChoice(next);
    stealthModeRef.current = next;
    setStealthMode(next);
    setReconnectToApply(false);
    userDisconnectedRef.current = false;
    blockedAttemptRef.current = Date.now();
    blockedClockRef.current = initialBlockedClock();
    if (connectingRef.current) {
      pendingStealthApplyRef.current = true;
      return;
    }
    clearReconnectTimer();
    reconnectingRef.current = false;
    setReconnecting(true);
    void connectVpn({ isReconnect: true, recover: capabilities.killSwitch }).then((ok) => {
      if (ok) {
        reconnectAttemptRef.current = 0;
        reconnectingRef.current = false;
        setReconnecting(false);
        setStatusMsg("");
      } else if (!userDisconnectedRef.current && subscriptionActiveRef.current && !recoveryGaveUpRef.current) {
        reconnectAttemptRef.current = 1;
        setStatusMsg("Reconnecting…");
        void attemptReconnect();
      } else {
        reconnectingRef.current = false;
        setReconnecting(false);
      }
    });
  }, [clearReconnectTimer, connectVpn, attemptReconnect, capabilities.killSwitch, capabilities.os]);

  const handleSignOut = useCallback(() => {
    // Make the app unauthenticated first. Disconnecting the tunnel and deleting
    // secure credentials can require privileged/native work and must not delay
    // the visible sign-out transition.
    authBootstrapGenerationRef.current += 1;
    if (user) clearCachedBillingStatus(user.account_id);
    setSubscriptionActive(false);
    setSubscriptionChecked(false);
    setShowPlans(false);
    setShowStealthSettings(false);
    setShowTunnelSettings(false);
    setShowShieldSettings(false);
    setShowHelp(false);
    setShowConnectionHistory(false);
    setShowTrustedWifi(false);
    setCheckoutUrl(null);
    userDisconnectedRef.current = true;
    clearReconnectTimer();
    if (connected || connecting) void handleDisconnect();
    setUser(null);
    setNewAccountId("");
    setShowSignOutConfirm(false);
    void doSignOut().catch(() => undefined);
  }, [connected, connecting, handleDisconnect, user, clearReconnectTimer]);

  const handleDeleteAccount = useCallback(async (password: string) => {
    if (!user || deletingAccount) return;
    setDeletingAccount(true);
    setDeleteAccountError("");
    try {
      const turnstileToken = user.email?.trim() ? "" : await obtainTurnstileToken();
      await doDeleteAccount({ password, turnstileToken });
      localStorage.removeItem("veritas_last_error");
      setLastError("");
      setDeletingAccount(false);
      handleSignOut();
    } catch (err) {
      setDeletingAccount(false);
      setDeleteAccountError(toUserMessage(err));
    }
  }, [user, deletingAccount, handleSignOut]);

  const handleSignOutEverywhere = useCallback(() => {
    setShowSettings(false);
    // Capture the current token before local sign-out erases it. The remote
    // request intentionally does not block the local logout or VPN teardown.
    const token = getStoredToken();
    if (token) {
      void nativeFetch(`${AUTH_API}/api/v1/auth/logout-all`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: "{}",
      }).catch(() => undefined);
    }
    handleSignOut();
  }, [handleSignOut]);

  const requestSignOut = useCallback(() => {
    setShowSettings(false);
    if (connected || connecting) setShowSignOutConfirm(true);
    else handleSignOut();
  }, [connected, connecting, handleSignOut]);

  const copyAccountId = useCallback(async () => {
    if (!newAccountId) return;
    try {
      await navigator.clipboard.writeText(newAccountId);
      setAccountIdCopied(true);
    } catch {
      setError("Could not copy to clipboard.");
    }
  }, [newAccountId]);

  // The card sits above the scrolling area, so this only moves anything when
  // the window is so short that the card is cut off.
  useEffect(() => {
    if (serviceAttention === 0) return;
    const card = serviceCardRef.current;
    if (!card || typeof card.scrollIntoView !== "function") return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" });
  }, [serviceAttention]);

  const runServiceAction = useCallback(async (kind: "restart" | "restore") => {
    if (serviceBusy) return;
    setServiceBusy(kind);
    setServiceFollowup(null);
    const which = kind === "restore" ? "restore" : serviceCard?.action === "enable" ? "enable" : "restart";
    try {
      const command = kind === "restore" ? "service_repair_elevated" : "service_ensure_running";
      const result = await invoke<string>(command);
      if (result === "declined") setServiceFollowup(followupFor(which, "declined"));
      else if (result !== "ok") setServiceFollowup(followupFor(which, "failed"));
      else if (kind === "restore") setServiceInternetCleared(true);
    } catch {
      setServiceFollowup(followupFor(which, "failed"));
    } finally {
      setServiceBusy(null);
    }
  }, [serviceBusy, serviceCard]);

  const shownServiceCard = serviceCard && serviceInternetCleared
    ? {
        ...serviceCard,
        internet: null,
        restore: false,
        restoreLabel: null,
        permissionHint: serviceCard.actionLabel ? serviceCard.permissionHint : null,
      }
    : serviceCard;

  const serviceHealthBanner = shownServiceCard ? (
    <div
      ref={serviceCardRef}
      id={SERVICE_CARD_ID}
      className={`service-health-banner${serviceAttentionClass(serviceAttention) ? ` ${serviceAttentionClass(serviceAttention)}` : ""}`}
      role="status"
    >
      <p>{shownServiceCard.body}</p>
      {serviceTapNoted && connectTapLineFor(shownServiceCard.reading) ? (
        <p className="service-health-tap">{connectTapLineFor(shownServiceCard.reading)}</p>
      ) : null}
      {shownServiceCard.permissionHint ? <p className="service-health-hint">{shownServiceCard.permissionHint}</p> : null}
      {shownServiceCard.actionLabel ? (
        <button
          type="button"
          className="btn-outline"
          disabled={serviceBusy !== null}
          onClick={() => { void runServiceAction("restart"); }}
        >
          {serviceBusy === "restart" ? RESTART_BUSY : shownServiceCard.actionLabel}
        </button>
      ) : null}
      {shownServiceCard.internet ? <p>{shownServiceCard.internet}</p> : null}
      {shownServiceCard.restore && shownServiceCard.restoreLabel ? (
        <button
          type="button"
          className="btn-outline"
          disabled={serviceBusy !== null}
          onClick={() => { void runServiceAction("restore"); }}
        >
          {serviceBusy === "restore" ? RESTORE_BUSY : shownServiceCard.restoreLabel}
        </button>
      ) : null}
      {serviceFollowup ? <p>{serviceFollowup}</p> : null}
    </div>
  ) : null;

  const killSwitchBanner = killSwitchLeftover && !connected && !connecting && !serviceCard ? (
    <div className="killswitch-banner" role="status">
      <p>Your internet is blocked by leftover VeritasVPN network settings.</p>
      <button
        type="button"
        className="btn-outline"
        disabled={killSwitchBusy}
        onClick={() => { void restoreLeftoverKillSwitch(); }}
      >
        {killSwitchBusy ? "Restoring…" : "Restore internet"}
      </button>
    </div>
  ) : null;

  const banners = (
    <>
      {serviceHealthBanner}
      {killSwitchBanner}
    </>
  );

  if (!user || (newAccountId && method === "accountId" && mode === "signup")) {
    const showingNewId = Boolean(newAccountId);
    if (pendingVerificationEmail) {
      return (
        <div className="app auth-screen">
          {banners}
          <div className="brand">
            <div className="auth-mark"><img className="brand-logo auth-logo" src={veritasMark} alt="VeritasVPN" /></div>
            <h1>VeritasVPN</h1>
          </div>
          <div className="auth-card">
            <h2>Verify your email</h2>
            <p className="auth-subcopy">
              Confirm your account creation by clicking the verification link we sent to <strong>{pendingVerificationEmail}</strong>.
            </p>
            {notice && <p className="notice-text">{notice}</p>}
            {error && <p className="error-text">{error}</p>}
            <button type="button" className="btn-primary btn-primary--rect" disabled={resendLoading} onClick={() => handleResendVerification(pendingVerificationEmail)}>
              {resendLoading ? "Sending verification email…" : "Resend verification email"}
            </button>
            <button type="button" className="auth-switch-link" onClick={() => { setPendingVerificationEmail(null); setError(""); setNotice(""); switchMode("signin"); }}>Back to sign in</button>
          </div>
        </div>
      );
    }
    if (forgotPassword) {
      return (
        <div className="app auth-screen">
          {banners}
          <div className="brand">
            <div className="auth-mark"><img className="brand-logo auth-logo" src={veritasMark} alt="VeritasVPN" /></div>
            <h1>VeritasVPN</h1>
          </div>
          <div className="auth-card">
            <h2>Reset your password</h2>
            <p className="auth-subcopy">
              {resetCooldown > 0
                ? `Check your inbox for a secure reset link. You can request another in ${resetCooldown} seconds.`
                : resetSent
                  ? "Check your inbox for a secure reset link."
                  : "Enter your email and we'll send you a secure reset link."}
            </p>
            {error && <p className="error-text">{error}</p>}
            <input type="email" placeholder="Email" value={email} onChange={(e) => { setEmail(e.target.value); setError(""); setResetSent(false); }} autoComplete="email" />
            <button type="button" className="btn-primary btn-primary--rect" disabled={loading || resetCooldown > 0} onClick={handleResetPassword}>
              {loading ? "Sending…" : resetCooldown > 0 ? `Try again in ${resetCooldown} s` : "Send reset link"}
            </button>
            <button type="button" className="auth-switch-link" onClick={() => { setForgotPassword(false); setError(""); setResetSent(false); }}>Back to sign in</button>
          </div>
        </div>
      );
    }

    return (
      <div className="app auth-screen">
        {banners}
        <div className="brand">
          <div className="auth-mark"><img className="brand-logo auth-logo" src={veritasMark} alt="VeritasVPN" /></div>
          <h1>VeritasVPN</h1>
          <p>The truth about online privacy</p>
        </div>
        {!showingNewId && (
          <div className="auth-tabs">
            <button className={mode === "signin" ? "active" : ""} onClick={() => switchMode("signin")} type="button">Sign in</button>
            <button className={mode === "signup" ? "active" : ""} onClick={() => switchMode("signup")} type="button">Sign up</button>
          </div>
        )}
        <form className="auth-card" onSubmit={handleAuth}>
          {notice && <p className="notice-text">{notice}</p>}
          {error && <p className="error-text">{error}</p>}
          {verificationResendEmail && (
            <button type="button" className="btn-outline" disabled={resendLoading} onClick={() => handleResendVerification()}>
              {resendLoading ? "Sending verification email…" : "Resend verification email"}
            </button>
          )}
          {showingNewId ? (
            <>
              <h2>Your Account ID</h2>
              <p className="auth-hint success">This is the only credential that can restore access to your anonymous account.</p>
              <div className="account-id-row">
                <code className="account-id-display">{newAccountId}</code>
                <button type="button" className="btn-icon" onClick={copyAccountId} aria-label="Copy Account ID">⧉</button>
              </div>
              {accountIdCopied && <p className="auth-hint success">Copied to clipboard</p>}
              <div className="account-warning">
                <span className="account-warning-icon" aria-hidden="true">⚠</span>
                <span>Save this ID in a password manager or another secure place now. If you lose it, the account and its access cannot be recovered.</span>
              </div>
              <button type="button" className="btn-primary" onClick={() => setNewAccountId("")}>Continue</button>
            </>
          ) : method === "email" ? (
            <>
              <input type="email" placeholder="Email" value={email} onChange={(e) => { setEmail(e.target.value); setError(""); setNotice(""); setVerificationResendEmail(""); }} required autoComplete="email" />
              <div className="password-field">
                <input type={passwordVisible ? "text" : "password"} placeholder="Password" value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} required minLength={10} autoComplete={mode === "signin" ? "current-password" : "new-password"} />
                <button type="button" className="password-toggle" onClick={() => setPasswordVisible((v) => !v)} aria-label={passwordVisible ? "Hide password" : "Show password"}>{passwordVisible ? "Hide" : "Show"}</button>
              </div>
              {mode === "signup" && (
                <>
                  <div className="password-field">
                    <input type={confirmVisible ? "text" : "password"} placeholder="Confirm password" value={confirmPassword} onChange={(e) => { setConfirmPassword(e.target.value); setError(""); }} required autoComplete="new-password" />
                    <button type="button" className="password-toggle" onClick={() => setConfirmVisible((v) => !v)} aria-label={confirmVisible ? "Hide confirmed password" : "Show confirmed password"}>{confirmVisible ? "Hide" : "Show"}</button>
                  </div>
                  <PasswordStrength password={password} />
                </>
              )}
              {mode === "signin" && (
                <button type="button" className="auth-forgot" onClick={() => { setForgotPassword(true); setError(""); }}>Forgot password?</button>
              )}
              <button type="submit" disabled={loading} className="btn-primary">
                {loading ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
              </button>
            </>
          ) : mode === "signin" ? (
            <>
              <input type="text" placeholder="Account ID" value={accountId} onChange={(e) => setAccountId(e.target.value)} required autoComplete="off" spellCheck={false} aria-label="Account ID" />
              <button type="submit" disabled={loading} className="btn-primary">{loading ? "Please wait…" : "Sign in"}</button>
            </>
          ) : (
            <>
              <p className="auth-hint">Creates an anonymous account. You'll get an Account ID to save — no email required.</p>
              <button type="submit" disabled={loading} className="btn-primary">{loading ? "Please wait…" : "Create anonymous account"}</button>
            </>
          )}
        </form>
        {!showingNewId && (
          <button type="button" className="auth-switch-link" onClick={() => switchMethod(method === "email" ? "accountId" : "email")}>
            {method === "email"
              ? mode === "signin" ? "Sign in with Account ID instead" : "Skip email — create anonymous account"
              : "Use email instead"}
          </button>
        )}
      </div>
    );
  }

  if (checkoutUrl) {
    return (
      <div className="app app-dashboard">
        {banners}
        <PaymentCheckoutScreen
          checkoutUrl={checkoutUrl}
          onClose={() => setCheckoutUrl(null)}
          onRefreshPlan={() => refreshBillingStatus().catch(() => undefined)}
          onCompleted={() => {
            setCheckoutUrl(null);
            setCheckoutSettlementPending(true);
            setShowPlans(true);
            void refreshBillingStatus();
          }}
        />
      </div>
    );
  }

  const onHome = !showPlans && !showTunnelSettings && !showStealthSettings && !showShieldSettings && !showNetworkMap && !showHelp && !showConnectionHistory && !showTrustedWifi;
  const wifiTrustBanner = pendingTrustSsid && onHome ? (
        <div className="blocked-network-card" role="status">
          <p>{trustedWifiCopy(getBillingLang()).notifBody}</p>
          <div className="blocked-network-actions">
            <button type="button" onClick={() => { void handleTrustPendingWifi(); pendingTrustSsidRef.current = null; setPendingTrustSsid(null); }}>
              {trustedWifiCopy(getBillingLang()).notifTrust}
            </button>
          </div>
          <button
            type="button"
            className="blocked-network-dismiss"
            onClick={() => { pendingTrustSsidRef.current = null; setPendingTrustSsid(null); }}
          >
            {trustedWifiCopy(getBillingLang()).cancel}
          </button>
        </div>
      ) : null;
  return (
    <div className="app app-dashboard">
      {wifiTrustBanner}
      {banners}
      {onHome && <header className="app-header blueprint-header">
        <img className="brand-logo" src={veritasLogo} alt="VeritasVPN" />
        <div className="header-actions">
          <button
            type="button"
            className="glass-icon-button"
            onClick={openHelp}
            aria-label="Help and support"
          >
            <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="12" cy="12" r="8" />
              <path d="M9.4 9.3a2.6 2.6 0 1 1 3.4 2.5c-.7.3-1.2.8-1.2 1.6V14" />
              <circle cx="12" cy="16.8" r="0.8" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <button
            ref={settingsCogRef}
            type="button"
            className="glass-icon-button"
            onClick={() => setShowSettings((open) => !open)}
            aria-label="Open settings"
            aria-expanded={showSettings}
            aria-controls="settings-drawer"
          >
            <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.3.6.9 1 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
          </button>
        </div>
      </header>}

      <main className="blueprint-main">
        {showHelp ? (
          <HelpSupport
            connected={connected}
            connecting={connecting || reconnecting}
            handshakeEpochSec={wgStats?.last_handshake_sec ?? 0}
            transport={transport}
            endpoint={diagEndpoint}
            lastError={lastError}
            onBack={() => setShowHelp(false)}
          />
        ) : showPlans ? (
          <AccountScreen
            email={user.email}
            accountId={user.account_id}
            billingStatus={billingStatus}
            billingLoading={billingLoading}
            billingBusy={billingBusy}
            checkoutMethod={checkoutMethod}
            billingError={billingError}
            selectedPlan={selectedPlan}
            showCancelConfirmation={showCancelConfirmation}
            onBack={() => setShowPlans(false)}
            onRefresh={() => refreshBillingStatus().catch((err) => setBillingError(billingErrorMessage(err, "status")))}
            onSelectPlan={setSelectedPlan}
            onCheckout={() => startCheckout()}
            paymentChoices={paymentChoicesFromMethods(paymentMethods)}
            paymentChoice={resolvePaymentChoice(paymentChoice, paymentChoicesFromMethods(paymentMethods))}
            onSelectPaymentChoice={setPaymentChoice}
            stablecoinCheckoutOpen={stablecoinCheckoutOpen}
            onCancelClick={() => setShowCancelConfirmation(true)}
            deletingAccount={deletingAccount}
            deleteError={deleteAccountError}
            onDeleteAccount={(password) => { void handleDeleteAccount(password); }}
            onCancelConfirm={() => cancelSubscription()}
            onCancelDismiss={() => setShowCancelConfirmation(false)}
          />
        ) : showShieldSettings ? (
          <ShieldSettingsScreen
            flags={shieldFlags}
            noticePrefs={shieldNoticePrefs}
            rows={shieldCategoryRows(shieldFlags, shieldBlocks)}
            isPremium={subscriptionActive}
            connected={connected}
            error={shieldError}
            shieldMode={shieldMode(shieldControl, shieldClockMs)}
            pausedUntilEpochMs={shieldControl.pausedUntilEpochMs}
            nowMs={shieldClockMs}
            onMasterChange={(on) => applyShieldTransition((state, now) => setMaster(state, on, now))}
            onPause={() => applyShieldTransition((state, now) => pauseShield(state, now))}
            onResume={() => applyShieldTransition((state, now) => resumeShield(state, now))}
            onChange={(next) => { void applyShieldFlags(next); }}
            onNoticeChange={(next) => {
              setShieldNoticePrefs(next);
              writeShieldNoticePrefs(next);
            }}
            onUpgrade={openAccount}
            onBack={() => setShowShieldSettings(false)}
          />
        ) : showStealthSettings ? (
          <StealthSettingsScreen
            choice={stealthMode}
            showReconnectBanner={reconnectToApply && (connected || reconnecting)}
            onChange={setStealthChoice}
            onBack={() => setShowStealthSettings(false)}
          />
        ) : showConnectionHistory ? (
          <ConnectionHistoryScreen
            store={historyStore}
            error={historyError}
            onToggleEnabled={handleToggleConnectionHistory}
            onDeleteAll={handleDeleteConnectionHistory}
            onBack={() => setShowConnectionHistory(false)}
          />
        ) : showTrustedWifi ? (
          <TrustedWifiScreen
            store={trustedWifiStore}
            error={trustedWifiError}
            permissionDenied={trustedWifiPermissionDenied}
            onToggleEnabled={handleToggleTrustedWifi}
            onRemove={handleRemoveTrustedWifi}
            onClear={handleClearTrustedWifi}
            onBack={() => setShowTrustedWifi(false)}
          />
        ) : showTunnelSettings ? (
          <TunnelSettingsScreen
            excludeLan={excludeLan}
            showReconnectBanner={reconnectToApply && (connected || reconnecting)}
            onExcludeLanChange={setExcludeLanValue}
            onBack={() => setShowTunnelSettings(false)}
          />
        ) : showNetworkMap ? (
          <section className="network-map-view">
            <div className="map-view-head"><div><span>NETWORK MAP</span><h2>Server location</h2></div><button type="button" onClick={() => setShowNetworkMap(false)}>Back</button></div>
            <ConnectionMap
              connected={connected}
              connecting={connecting || reconnecting}
            />
            <div className="map-summary">
              <div><span>CONNECTION</span><strong>{connected ? "Encrypted route active" : connecting || reconnecting ? "Establishing route…" : "No secure route"}</strong></div>
              <b className={connected ? "on" : connecting || reconnecting ? "connecting" : ""}>{connected ? "SECURED" : connecting || reconnecting ? "CONNECTING" : "OFFLINE"}</b>
            </div>
          </section>
        ) : (
          <HomeStage
            connected={connected}
            connecting={connecting || reconnecting}
            subscriptionChecked={subscriptionChecked}
            subscriptionActive={subscriptionActive}
            transport={transport}
            blocked={serviceDegraded ? { visible: false, offerStealth: false, suggestOtherNetwork: false } : blockedStep}
            onSwitchToStealth={applyStealthNow}
            onDismissBlocked={() => setBlockedDismissed(true)}
            wgStats={wgStats}
            dnsBlockedThisSession={dnsBlockedThisSession}
            dnsGateway={dnsGateway}
            shieldRows={subscriptionActive ? shieldCategoryRows(shieldFlags, shieldBlocks) : []}
            shieldBanner={shieldBanner}
            onOpenShield={openShieldSettings}
            statusMsg={statusMsg}
            statusSticky={statusSticky || isStickyStatusMessage(statusMsg)}
            onConnect={() => { void handleConnect(); }}
            onDisconnect={() => { void handleDisconnect(); }}
            onGetPremium={openAccount}
            onDismissStatus={dismissStatus}
            restorePending={killSwitchBusy}
            serviceHold={serviceCard?.holdProtected === true}
            onServiceBlockedTap={() => { void blockIfServiceDown(true); }}
            dataUsage={capabilities.os === "linux" ? dataUsage : undefined}
            dataUsageError={dataUsageError}
            onResetDataUsage={capabilities.os === "linux" ? handleResetDataUsage : undefined}
          />
        )}
      </main>

      <SettingsDrawer
        open={showSettings}
        onClose={closeSettings}
        returnFocusRef={settingsCogRef}
        showStealth={capabilities.stealth}
        showAutostart={capabilities.os === "windows"}
        autostart={startWithWindows}
        onToggleAutostart={() => void toggleAutostart()}
        onOpenAccount={openAccount}
        onOpenNetworkMap={openNetworkMap}
        onOpenStealthSettings={openStealthSettings}
        onOpenShieldSettings={openShieldSettings}
        onOpenTunnelSettings={openTunnelSettings}
        onOpenConnectionHistory={capabilities.os === "linux" ? openConnectionHistory : undefined}
        onOpenTrustedWifi={capabilities.os === "linux" ? openTrustedWifi : undefined}
        onOpenHelp={openHelp}
        onSignOutEverywhere={handleSignOutEverywhere}
        onRequestSignOut={requestSignOut}
      />

      {showSignOutConfirm && (
        <div className="dialog-overlay" role="presentation" onClick={() => setShowSignOutConfirm(false)}>
          <div className="dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <strong>Sign out from this device?</strong>
            <p>Signing out will disconnect your VPN. Continue?</p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setShowSignOutConfirm(false)}>Cancel</button>
              <button type="button" className="danger-solid" onClick={handleSignOut}>Sign out from this device</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
