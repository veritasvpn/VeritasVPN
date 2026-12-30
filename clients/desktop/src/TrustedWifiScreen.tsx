import { useState, useSyncExternalStore } from "react";
import { getBillingLang, subscribeBillingLang } from "./billingCopy";
import { trustedWifiCopy, type TrustedWifiStore } from "./trustedWifi";
import { ScreenTopBar } from "./SettingsDrawer";

export function TrustedWifiScreen({
  store,
  error,
  permissionDenied,
  onToggleEnabled,
  onRemove,
  onClear,
  onBack,
}: {
  store: TrustedWifiStore;
  error: string;
  permissionDenied: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  onRemove: (hash: string) => void;
  onClear: () => void;
  onBack: () => void;
}) {
  const lang = useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const copy = trustedWifiCopy(lang);
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <section className="subscreen">
      <ScreenTopBar eyebrow={copy.eyebrow} title={copy.title} onBack={onBack} backLabel={copy.back} />
      <div className="subscreen-body">
        <button
          type="button"
          className="settings-switch"
          aria-pressed={store.enabled}
          onClick={() => onToggleEnabled(!store.enabled)}
        >
          <span className="settings-switch-copy">
            <strong>{copy.toggleTitle}</strong>
            <span>{copy.toggleBody}</span>
          </span>
          <span className={`settings-switch-track${store.enabled ? " is-on" : ""}`} aria-hidden="true">
            <span className="settings-switch-thumb" />
          </span>
        </button>

        {permissionDenied && store.enabled && (
          <p className="feature-empty-note" role="status">{copy.permissionHint}</p>
        )}

        {error && (
          <div className="status-msg warn" role="alert">
            <span>{error}</span>
          </div>
        )}

        <p className="settings-drawer-label" style={{ marginTop: 16 }}>{copy.listTitle}</p>
        {store.trusted.length === 0 ? (
          <p className="feature-empty-note">{copy.emptyTrusted}</p>
        ) : (
          <div className="history-list" role="list">
            {store.trusted.map((hash) => (
              <div key={hash} className="history-row" role="listitem">
                <div className="history-row-top">
                  <strong className="history-time">{hash.slice(0, 12)}…</strong>
                  <button type="button" className="data-usage-reset-btn" onClick={() => onRemove(hash)}>
                    {copy.remove}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {store.trusted.length > 0 && (
          <button type="button" className="btn-danger-outline" onClick={() => setConfirmClear(true)}>
            {copy.clearList}
          </button>
        )}

        <p className="feature-privacy-footer">{copy.footer}</p>
      </div>

      {confirmClear && (
        <div className="dialog-overlay" role="presentation" onClick={() => setConfirmClear(false)}>
          <div className="dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <strong>{copy.clearConfirmTitle}</strong>
            <p>{copy.clearConfirmBody}</p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setConfirmClear(false)}>{copy.cancel}</button>
              <button
                type="button"
                className="danger-solid"
                onClick={() => {
                  setConfirmClear(false);
                  onClear();
                }}
              >
                {copy.clearConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
