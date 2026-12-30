import { useState, useSyncExternalStore } from "react";
import { getBillingLang, subscribeBillingLang } from "./billingCopy";
import {
  connectionHistoryCopy,
  formatHistoryDuration,
  formatHistoryTimestamp,
  type ConnectionHistoryStore,
} from "./connectionHistory";
import { ScreenTopBar } from "./SettingsDrawer";

export function ConnectionHistoryScreen({
  store,
  error,
  onToggleEnabled,
  onDeleteAll,
  onBack,
}: {
  store: ConnectionHistoryStore;
  error: string;
  onToggleEnabled: (enabled: boolean, alsoDelete: boolean) => void;
  onDeleteAll: () => void;
  onBack: () => void;
}) {
  const lang = useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const copy = connectionHistoryCopy(lang);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [askDeleteOnDisable, setAskDeleteOnDisable] = useState(false);

  const handleToggle = () => {
    if (store.enabled) {
      if (store.entries.length > 0) {
        setAskDeleteOnDisable(true);
      } else {
        onToggleEnabled(false, false);
      }
    } else {
      onToggleEnabled(true, false);
    }
  };

  return (
    <section className="subscreen">
      <ScreenTopBar eyebrow={copy.eyebrow} title={copy.title} onBack={onBack} backLabel={copy.back} />

      <div className="subscreen-body">
        <button
          type="button"
          className="settings-switch"
          aria-pressed={store.enabled}
          onClick={handleToggle}
        >
          <span className="settings-switch-copy">
            <strong>{copy.toggleTitle}</strong>
            <span>{copy.toggleBody}</span>
          </span>
          <span className={`settings-switch-track${store.enabled ? " is-on" : ""}`} aria-hidden="true">
            <span className="settings-switch-thumb" />
          </span>
        </button>

        {error && (
          <div className="status-msg warn" role="alert">
            <span>{error}</span>
          </div>
        )}

        {store.entries.length === 0 ? (
          <p className="feature-empty-note">{store.enabled ? copy.emptyOn : copy.emptyOff}</p>
        ) : (
          <div className="history-list" role="list">
            {store.entries.map((entry, idx) => (
              <div key={`${entry.start_ms}-${idx}`} className="history-row" role="listitem">
                <div className="history-row-top">
                  <strong className="history-time">{formatHistoryTimestamp(entry.start_ms, lang)}</strong>
                  <span className="history-mode-badge">
                    {entry.mode === "stealth" ? copy.modeStealth : copy.modeDirect}
                  </span>
                </div>
                <div className="history-row-meta">
                  <span>{formatHistoryDuration(entry.duration_ms, lang)}</span>
                  <span>·</span>
                  <span>{entry.end_reason === "user" ? copy.reasonUser : copy.reasonLost}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        {store.entries.length > 0 && (
          <button
            type="button"
            className="btn-danger-outline"
            onClick={() => setConfirmDelete(true)}
          >
            {copy.deleteBtn}
          </button>
        )}

        <p className="feature-privacy-footer">{copy.footer}</p>
      </div>

      {confirmDelete && (
        <div className="dialog-overlay" role="presentation" onClick={() => setConfirmDelete(false)}>
          <div className="dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <strong>{copy.deleteConfirmTitle}</strong>
            <p>{copy.deleteConfirmBody}</p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setConfirmDelete(false)}>{copy.cancel}</button>
              <button
                type="button"
                className="danger-solid"
                onClick={() => {
                  setConfirmDelete(false);
                  onDeleteAll();
                }}
              >
                {copy.deleteConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}

      {askDeleteOnDisable && (
        <div className="dialog-overlay" role="presentation" onClick={() => setAskDeleteOnDisable(false)}>
          <div className="dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <strong>{copy.disableAskTitle}</strong>
            <p>{copy.disableAskBody}</p>
            <div className="dialog-actions">
              <button
                type="button"
                onClick={() => {
                  setAskDeleteOnDisable(false);
                  onToggleEnabled(false, false);
                }}
              >
                {copy.disableKeep}
              </button>
              <button
                type="button"
                className="danger-solid"
                onClick={() => {
                  setAskDeleteOnDisable(false);
                  onToggleEnabled(false, true);
                }}
              >
                {copy.disableDelete}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
