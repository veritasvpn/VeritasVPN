import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject, type TransitionEvent } from "react";
import { bt, getBillingLang, setBillingLang, subscribeBillingLang, type BillingLang } from "./billingCopy";
import type { ShieldFlags, ShieldNoticePrefs } from "./shield";
import type { ShieldCategoryRow } from "./shieldNotices";
import { formatRemaining, type ShieldMode } from "./shieldControl";
import { shieldControlCopy } from "./shieldControlCopy";
import { connectionHistoryCopy } from "./connectionHistory";
import { trustedWifiCopy } from "./trustedWifi";

export type StealthChoice = "auto" | "udp" | "stealth";

export type SettingsDrawerProps = {
  open: boolean;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  showStealth: boolean;
  showAutostart: boolean;
  autostart: boolean;
  onToggleAutostart: () => void;
  onOpenAccount: () => void;
  onOpenNetworkMap: () => void;
  onOpenStealthSettings: () => void;
  onOpenShieldSettings: () => void;
  onOpenTunnelSettings: () => void;
  onOpenConnectionHistory?: () => void;
  onOpenTrustedWifi?: () => void;
  onOpenHelp: () => void;
  onSignOutEverywhere: () => void;
  onRequestSignOut: () => void;
};

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function IconAccount() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="8" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M5.5 19.2c1.2-3 3.4-4.4 6.5-4.4s5.3 1.4 6.5 4.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function IconMap() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M4 12h16M12 4c2.4 2.4 3.6 5 3.6 8s-1.2 5.6-3.6 8c-2.4-2.4-3.6-5-3.6-8s1.2-5.6 3.6-8z" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

function IconStealth() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12s3.2-6 8-6 8 6 8 6-3.2 6-8 6-8-6-8-6z" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M5 5l14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function IconShield() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.2 19 6v5.2c0 4.2-2.7 7.4-7 9.1-4.3-1.7-7-4.9-7-9.1V6l7-2.8z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M9.2 12.1 11.1 14l3.8-4.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconSplit() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 5v5c0 3 2.2 5 6 5h2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M14 11l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 5h4v4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconDevices() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="5" width="12" height="9" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <rect x="9" y="10" width="12" height="9" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

function IconLogout() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 6H7.5A1.5 1.5 0 0 0 6 7.5v9A1.5 1.5 0 0 0 7.5 18H10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M11 12h8M16 8.5 19.5 12 16 15.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconHistory() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M12 8v4l2.8 1.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconWifi() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3.5 9.5c4.7-4.2 12.3-4.2 17 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M6.5 12.8c3.1-2.8 7.9-2.8 11 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9.5 16c1.5-1.3 3.5-1.3 5 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="19" r="1.2" fill="currentColor" />
    </svg>
  );
}

function IconHelp() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M9.4 9.3a2.6 2.6 0 1 1 3.4 2.5c-.7.3-1.2.8-1.2 1.6V14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="16.8" r="0.8" fill="currentColor" />
    </svg>
  );
}

function IconChevron() {
  return (
    <svg className="settings-chevron" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function NavItem({
  label,
  note,
  danger,
  icon,
  onClick,
}: {
  label: string;
  note?: string;
  danger?: boolean;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`settings-nav-row${danger ? " is-danger" : ""}`} onClick={onClick}>
      <span className={`settings-nav-icon${danger ? " is-danger" : ""}`}>{icon}</span>
      <span className="settings-nav-copy">
        <span className="settings-nav-label">{label}</span>
        {note && <span className="settings-nav-note">{note}</span>}
      </span>
      {!danger && <IconChevron />}
    </button>
  );
}

export function SettingsDrawer({
  open,
  onClose,
  returnFocusRef,
  showStealth,
  showAutostart,
  autostart,
  onToggleAutostart,
  onOpenAccount,
  onOpenNetworkMap,
  onOpenStealthSettings,
  onOpenShieldSettings,
  onOpenTunnelSettings,
  onOpenConnectionHistory,
  onOpenTrustedWifi,
  onOpenHelp,
  onSignOutEverywhere,
  onRequestSignOut,
}: SettingsDrawerProps) {
  const billingLang = useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const [present, setPresent] = useState(open);
  const [animOpen, setAnimOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) {
      setPresent(true);
      const frame = requestAnimationFrame(() => {
        requestAnimationFrame(() => setAnimOpen(true));
      });
      return () => cancelAnimationFrame(frame);
    }
    setAnimOpen(false);
  }, [open]);

  useEffect(() => {
    if (!present || !animOpen) return;

    closeBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;

      const root = drawerRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [present, animOpen, onClose]);

  const handlePanelTransitionEnd = (event: TransitionEvent<HTMLElement>) => {
    if (event.target !== drawerRef.current || event.propertyName !== "transform") return;
    if (!animOpen && !open) {
      setPresent(false);
      returnFocusRef.current?.focus();
    }
  };

  if (!present) return null;

  return (
    <div className={`settings-drawer-root${animOpen ? " is-open" : ""}`} aria-hidden={!animOpen}>
      <button
        type="button"
        className="settings-drawer-scrim"
        aria-label="Close settings"
        tabIndex={-1}
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        id="settings-drawer"
        className="settings-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onTransitionEnd={handlePanelTransitionEnd}
      >
        <header className="settings-drawer-head">
          <h2>Settings</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="settings-drawer-close"
            aria-label="Close settings"
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div className="settings-drawer-body">
          <section className="settings-drawer-section" aria-label="Account and tools">
            <p className="settings-drawer-label">Account &amp; tools</p>
            <div className="settings-group">
              <NavItem label="Account" icon={<IconAccount />} onClick={onOpenAccount} />
              <NavItem label="Network map" icon={<IconMap />} onClick={onOpenNetworkMap} />
              <NavItem label="Help" note="Support and diagnostics" icon={<IconHelp />} onClick={onOpenHelp} />
            </div>
          </section>

          <section className="settings-drawer-section" aria-label="Connection">
            <p className="settings-drawer-label">Connection</p>
            <div className="settings-group">
              {showStealth && (
                <NavItem
                  label="Stealth"
                  note="Auto · UDP only · Stealth always"
                  icon={<IconStealth />}
                  onClick={onOpenStealthSettings}
                />
              )}
              <NavItem
                label="Veritas Shield"
                note="Ads · malicious · trackers · adult"
                icon={<IconShield />}
                onClick={onOpenShieldSettings}
              />
              <NavItem
                label="Split tunnel"
                note="Exclude LAN"
                icon={<IconSplit />}
                onClick={onOpenTunnelSettings}
              />
              {onOpenConnectionHistory && (
                <NavItem
                  label={connectionHistoryCopy(billingLang).navLabel}
                  note={connectionHistoryCopy(billingLang).navNote}
                  icon={<IconHistory />}
                  onClick={onOpenConnectionHistory}
                />
              )}
              {onOpenTrustedWifi && (
                <NavItem
                  label={trustedWifiCopy(billingLang).navLabel}
                  note={trustedWifiCopy(billingLang).navNote}
                  icon={<IconWifi />}
                  onClick={onOpenTrustedWifi}
                />
              )}
              {showAutostart && (
                <button
                  type="button"
                  className="settings-switch"
                  aria-pressed={autostart}
                  onClick={onToggleAutostart}
                >
                  <span className="settings-switch-copy">
                    <strong>Start when I sign in</strong>
                    <span>Off until you turn it on. The tunnel service still starts with Windows.</span>
                  </span>
                  <span className={`settings-switch-track${autostart ? " is-on" : ""}`} aria-hidden="true">
                    <span className="settings-switch-thumb" />
                  </span>
                </button>
              )}
            </div>
          </section>

          <section className="settings-drawer-section" aria-label="Billing language">
            <p className="settings-drawer-label">{bt("settings_language")}</p>
            <div className="settings-group">
              <div className="settings-language" role="group" aria-label={bt("settings_language")}>
                <span className="settings-language-note">{bt("settings_language_note")}</span>
                <div className="settings-language-switch">
                  {(["en", "es"] as BillingLang[]).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      lang={lang}
                      aria-pressed={billingLang === lang}
                      className={billingLang === lang ? "is-active" : ""}
                      onClick={() => setBillingLang(lang)}
                    >
                      {lang === "en" ? "EN" : "ES"}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="settings-drawer-section" aria-label="Session">
            <p className="settings-drawer-label">Session</p>
            <div className="settings-group">
              <NavItem
                label="Sign out from all devices"
                danger
                icon={<IconDevices />}
                onClick={() => void onSignOutEverywhere()}
              />
              <NavItem
                label="Sign out from this device"
                danger
                icon={<IconLogout />}
                onClick={onRequestSignOut}
              />
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}

function BackIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

export function ScreenTopBar({
  eyebrow,
  title,
  onBack,
  backLabel = "Back",
}: {
  eyebrow: string;
  title: string;
  onBack: () => void;
  backLabel?: string;
}) {
  return (
    <header className="screen-topbar">
      <button type="button" className="glass-icon-button" onClick={onBack} aria-label={backLabel}>
        <BackIcon />
      </button>
      <div>
        <p className="screen-eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
      </div>
    </header>
  );
}

export function ReconnectBanner() {
  return (
    <div className="tunnel-reconnect-banner" role="status">
      <i aria-hidden="true" />
      <span>Reconnect from Home to apply these changes</span>
    </div>
  );
}

export function StealthSettingsScreen({
  choice,
  showReconnectBanner,
  onChange,
  onBack,
}: {
  choice: StealthChoice;
  showReconnectBanner: boolean;
  onChange: (next: StealthChoice) => void;
  onBack: () => void;
}) {
  const options: { id: StealthChoice; title: string; subtitle: string }[] = [
    {
      id: "auto",
      title: "Auto",
      subtitle: "Uses UDP. If a network blocks it, the app suggests Stealth.",
    },
    {
      id: "udp",
      title: "UDP only",
      subtitle: "Plain WireGuard over UDP. Never fall back to Stealth.",
    },
    {
      id: "stealth",
      title: "Stealth always",
      subtitle: "Start with WireGuard inside TLS. Use this on networks that block UDP.",
    },
  ];
  return (
    <section className="tunnel-settings" aria-label="Stealth">
      <ScreenTopBar eyebrow="CONNECTION" title="Stealth" onBack={onBack} />
      {showReconnectBanner && <ReconnectBanner />}
      <p className="tunnel-section-label">TRANSPORT</p>
      <p className="tunnel-lead">
        Choose how VeritasVPN carries WireGuard. Auto is the default. Reconnect from Home to apply a change.
      </p>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`transport-choice${choice === option.id ? " is-selected" : ""}`}
          aria-pressed={choice === option.id}
          onClick={() => onChange(option.id)}
        >
          <span className={`transport-radio${choice === option.id ? " is-on" : ""}`} aria-hidden="true" />
          <span>
            <strong>{option.title}</strong>
            <span>{option.subtitle}</span>
          </span>
        </button>
      ))}
    </section>
  );
}

function ShieldMasterCard({
  mode,
  pausedUntilEpochMs,
  nowMs,
  onMasterChange,
  onPause,
  onResume,
}: {
  mode: ShieldMode;
  pausedUntilEpochMs: number;
  nowMs?: number;
  onMasterChange?: (on: boolean) => void;
  onPause?: () => void;
  onResume?: () => void;
}) {
  const lang = useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const copy = shieldControlCopy(lang);
  const on = mode === "on";
  const remaining = Math.max(0, pausedUntilEpochMs - (nowMs ?? Date.now()));
  return (
    <div className={`shield-master-card${on ? " is-on" : ""}`}>
      <div className="shield-master-head">
        <div className="tunnel-toggle-copy">
          <strong>{copy.masterTitle}</strong>
          <span className={`shield-master-state${on ? " is-on" : ""}`}>{copy.state[mode]}</span>
          <span>{copy.masterSubtitle}</span>
        </div>
        <button
          type="button"
          className="shield-switch"
          aria-pressed={on}
          aria-label={copy.masterTitle}
          onClick={() => onMasterChange?.(!on)}
        >
          <i className={on ? "on" : ""} aria-hidden="true" />
        </button>
      </div>
      {mode === "on" && (
        <div className="shield-master-actions">
          <button type="button" className="shield-pill" onClick={() => onPause?.()}>
            {copy.pause}
          </button>
        </div>
      )}
      {mode === "paused" && (
        <div className="shield-master-actions">
          <p className="shield-paused-countdown" role="status">{copy.pausedCountdown(formatRemaining(remaining))}</p>
          <p className="shield-protection-notice">{copy.pausedNotice}</p>
          <button type="button" className="shield-pill is-primary" onClick={() => onResume?.()}>
            {copy.resumeNow}
          </button>
        </div>
      )}
      {mode === "off" && (
        <div className="shield-master-actions">
          <p className="shield-protection-notice">{copy.offNotice}</p>
        </div>
      )}
    </div>
  );
}

export function ShieldSettingsScreen({
  flags,
  noticePrefs,
  rows,
  isPremium,
  connected,
  error,
  shieldMode = "on",
  pausedUntilEpochMs = 0,
  nowMs,
  onMasterChange,
  onPause,
  onResume,
  onChange,
  onNoticeChange,
  onUpgrade,
  onBack,
}: {
  flags: ShieldFlags;
  noticePrefs: ShieldNoticePrefs;
  rows: ShieldCategoryRow[];
  isPremium: boolean;
  connected: boolean;
  error: string;
  shieldMode?: ShieldMode;
  pausedUntilEpochMs?: number;
  nowMs?: number;
  onMasterChange?: (on: boolean) => void;
  onPause?: () => void;
  onResume?: () => void;
  onChange: (next: ShieldFlags) => void;
  onNoticeChange: (next: ShieldNoticePrefs) => void;
  onUpgrade: () => void;
  onBack: () => void;
}) {
  useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const toggles: { key: keyof ShieldFlags; title: string; subtitle: string }[] = [
    {
      key: "block_ads",
      title: "Block ads",
      subtitle: "Stop known ad domains from resolving. A page can still show an ad that is not a separate domain.",
    },
    {
      key: "block_malicious",
      title: "Block malicious sites",
      subtitle: "Malware, phishing, scam, and cryptomining domains.",
    },
    {
      key: "block_trackers",
      title: "Block trackers",
      subtitle: "Stop known tracker domains from resolving. A tracker served from the site itself can still run.",
    },
    {
      key: "block_adult",
      title: "Block adult sites",
      subtitle: "Known adult domains. Shield does not scan page content.",
    },
  ];
  return (
    <section className="tunnel-settings" aria-label="Veritas Shield">
      <ScreenTopBar eyebrow="CONNECTION" title="Veritas Shield" onBack={onBack} />
      <p className="tunnel-section-label">ADVANCED VPN PROTECTION</p>
      <p className="tunnel-lead">
        Blocks known domains in DNS while you are connected. Ads or trackers loaded from the site itself can still run.
      </p>
      <p className="tunnel-lead">
        {!isPremium
          ? "A free account cannot connect, so Shield is not filtering. Premium connects with malicious sites and trackers on. Ads and adult sites stay off until you turn them on."
          : connected
            ? "Changes apply to this connection immediately."
            : "Saved on this device. Applied the next time you connect."}
      </p>
      {error && <p className="shield-error" role="alert">{error}</p>}
      {isPremium && (
        <ShieldMasterCard
          mode={shieldMode}
          pausedUntilEpochMs={pausedUntilEpochMs}
          nowMs={nowMs}
          onMasterChange={onMasterChange}
          onPause={onPause}
          onResume={onResume}
        />
      )}
      {isPremium && <p className="tunnel-section-label">{shieldControlCopy().advanced}</p>}
      {toggles.map((row) => (
        <div key={row.key} className={`tunnel-toggle-card${flags[row.key] && isPremium ? " is-on" : ""}`}>
          <div className="tunnel-toggle-copy">
            <strong>{row.title}</strong>
            <span>{row.subtitle}</span>
          </div>
          {isPremium ? (
            <button
              type="button"
              className="shield-switch"
              aria-pressed={flags[row.key]}
              aria-label={row.title}
              onClick={() => onChange({ ...flags, [row.key]: !flags[row.key] })}
            >
              <i className={flags[row.key] ? "on" : ""} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className="shield-upgrade" onClick={onUpgrade}>
              Upgrade
            </button>
          )}
        </div>
      ))}
      {isPremium && (
        <>
          <p className="tunnel-section-label">BLOCKED</p>
          <p className="tunnel-lead">Counts are for this account, in UTC. A category that is off is not shown as blocked.</p>
          {rows.map((row) => (
            <div key={row.group} className="live-stats-dns">
              <span>{row.label}</span>
              <strong>{row.enabled ? `${row.today} today · ${row.week} this week` : "Off"}</strong>
            </div>
          ))}
          <p className="tunnel-section-label">NOTICES</p>
          <p className="tunnel-lead">A notice names the blocked site. Adult notices do not include the site name. Trackers, ads, and adult notices stay off unless you turn them on.</p>
          {([
            ["malicious", "Malicious sites", flags.block_malicious],
            ["trackers", "Trackers", flags.block_trackers],
            ["ads", "Ads", flags.block_ads],
            ["adult", "Adult sites", flags.block_adult],
          ] as const).map(([key, label, filterOn]) => (
            <div key={key} className="tunnel-toggle-card">
              <div className="tunnel-toggle-copy">
                <strong>{filterOn ? `Notify for ${label}` : `${label} filter is off`}</strong>
              </div>
              <button
                type="button"
                className="shield-switch"
                aria-pressed={filterOn && noticePrefs[key]}
                aria-label={`Notify for ${label}`}
                disabled={!filterOn}
                onClick={() => onNoticeChange({ ...noticePrefs, [key]: !noticePrefs[key] })}
              >
                <i className={filterOn && noticePrefs[key] ? "on" : ""} aria-hidden="true" />
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}

export function TunnelSettingsScreen({
  excludeLan,
  showReconnectBanner,
  onExcludeLanChange,
  onBack,
}: {
  excludeLan: boolean;
  showReconnectBanner: boolean;
  onExcludeLanChange: (next: boolean) => void;
  onBack: () => void;
}) {
  return (
    <section className="tunnel-settings" aria-label="Split tunnel">
      <ScreenTopBar eyebrow="CONNECTION" title="Split tunnel" onBack={onBack} />
      {showReconnectBanner && <ReconnectBanner />}
      <p className="tunnel-section-label">ROUTING</p>
      <div className="tunnel-route-summary">
        <span className="tunnel-route-dot" aria-hidden="true" />
        <div>
          <strong>Protected connection</strong>
          <b>Route your internet through VeritasVPN</b>
          <span>Your browser, apps, and DNS use the encrypted WireGuard tunnel unless you choose a local-network exception below.</span>
        </div>
      </div>
      <button
        type="button"
        className={`tunnel-toggle-card${excludeLan ? " is-on" : ""}`}
        onClick={() => onExcludeLanChange(!excludeLan)}
        aria-pressed={excludeLan}
      >
        <div className="tunnel-toggle-copy">
          <strong>Allow local network access</strong>
          <span>Keep devices on your home, office, or hotel network reachable. Internet traffic still uses VeritasVPN.</span>
        </div>
        <i className={excludeLan ? "on" : ""} aria-hidden="true" />
      </button>
    </section>
  );
}
