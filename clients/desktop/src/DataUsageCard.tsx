import { useState, useSyncExternalStore } from "react";
import { getBillingLang, subscribeBillingLang } from "./billingCopy";
import { dataUsageCopy, formatUsageBytes, type DataUsageStore } from "./dataUsage";

export function DataUsageCard({
  usage,
  error,
  onReset,
}: {
  usage: DataUsageStore;
  error: string;
  onReset: () => void;
}) {
  const lang = useSyncExternalStore(subscribeBillingLang, getBillingLang, getBillingLang);
  const copy = dataUsageCopy(lang);
  const [confirmReset, setConfirmReset] = useState(false);

  const monthTotal = usage.month_rx + usage.month_tx;
  const todayTotal = usage.today_rx + usage.today_tx;

  return (
    <div className="data-usage-card" aria-label={copy.cardLabel}>
      <div className="data-usage-head">
        <span className="live-stats-label">{copy.cardLabel}</span>
        <button
          type="button"
          className="data-usage-reset-btn"
          onClick={() => setConfirmReset(true)}
        >
          {copy.resetBtn}
        </button>
      </div>

      <div className="data-usage-month">
        <span className="data-usage-subtitle">{copy.thisMonthTitle}</span>
        <strong className="data-usage-total">{formatUsageBytes(monthTotal, lang)}</strong>
      </div>

      <div className="data-usage-split">
        <div>
          <span>{copy.download}</span>
          <strong>{formatUsageBytes(usage.month_rx, lang)}</strong>
        </div>
        <div>
          <span>{copy.upload}</span>
          <strong>{formatUsageBytes(usage.month_tx, lang)}</strong>
        </div>
        <div>
          <span>{copy.todayLabel}</span>
          <strong>{formatUsageBytes(todayTotal, lang)}</strong>
        </div>
      </div>

      {error && <p className="data-usage-error" role="alert">{error}</p>}
      <p className="data-usage-note">{copy.note}</p>

      {confirmReset && (
        <div className="dialog-overlay" role="presentation" onClick={() => setConfirmReset(false)}>
          <div className="dialog-card" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <strong>{copy.resetConfirmTitle}</strong>
            <p>{copy.resetConfirmBody}</p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setConfirmReset(false)}>{copy.cancel}</button>
              <button
                type="button"
                className="danger-solid"
                onClick={() => {
                  setConfirmReset(false);
                  onReset();
                }}
              >
                {copy.resetConfirmAction}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
