# Runbook: Paid Billing Order Not Credited

Use this runbook when `BillingPaidNotCredited` or `BillingNeedsReview` fires, or when a customer writes to `contact@veritasvpn.cloud` saying they paid for Premium and their time was not added.

**Rule:** Never edit `subscriptions` or `payment_records` by hand with SQL. Always let `billing-svc` settle and credit the account through its idempotent reconciliation or webhook path so NATS entitlement events (`subscription.renewed`) are emitted and double-crediting is impossible.

---

## 1. What to ask the customer (and what never to ask for)

Ask the customer for:
- Their **Account ID** (the 16-character VeritasVPN account ID shown on the Account page).
- Their **payment reference** (BTCPay invoice ID, or MoonPay order reference once stablecoin checkout is live) and approximate payment date/time.

Never ask for a wallet seed phrase, private key, or personal identity documents.

---

## 2. Look up the order (read-only)

### Step A — Check the payment provider
1. **Bitcoin (BTCPay):** Open the BTCPay Server dashboard (behind Cloudflare Access) -> **Invoices**, search by the invoice ID or payment date/amount, and confirm the invoice status is **Settled** (not `Processing` / unconfirmed, `Expired`, or `Invalid`).
   - If the invoice is still **Processing**, no action is needed: Bitcoin is waiting for on-chain confirmations and will credit automatically once settled.
   - If the invoice is **Expired** or **Invalid** with no confirmed payment, no funds were settled; reply to the customer that they can start a new checkout.
2. **Stablecoins (MoonPay, once live in B7):** Open the MoonPay Commerce dashboard -> **Transactions**, search by the order reference (`ref`) or timestamp, and verify status is `SUCCESS` on Solana for the expected asset and amount.

### Step B — Check `billing-svc` logs on the Dell
SSH to the Dell OptiPlex 3060 as `jpg` (do **not** use `sudo`):

```bash
# Check pod health and recent reconciliation / settlement logs
kubectl -n veritas get pods -l app=billing-svc
kubectl -n veritas logs deploy/billing-svc --since=6h | grep -E "reconcile|late settlement|premium activated|btcpay webhook"
```

Notes:
- `billing-svc` logs hashed identifiers (`account_hash`, `invoice_hash`), never raw Account IDs or wallet addresses.
- Look for `reconcile failed to credit settled payment` (which drives `veritas_billing_paid_not_credited`) or `late settlement completed from failed payment; needs review`.

### Step C — Check live metrics (cluster-internal)
```bash
kubectl -n veritas exec deploy/billing-svc -- wget -qO- http://127.0.0.1:8080/metrics | grep '^veritas_billing_'
```

---

## 3. Credit the account by re-running reconciliation (no manual SQL)

Choose the lightest option that fits:

1. **Fastest (customer-triggered):** Ask the customer to open and refresh `https://veritasvpn.cloud/account/` (or reload the Account screen in the Linux/Android app). `GET /api/v1/billing/status` automatically checks the provider for any pending payment on that account (including active Premium early renewals) and credits it idempotently.
2. **Replay webhook from BTCPay:** In BTCPay Server -> **Store Settings -> Webhooks -> Deliveries**, find the `InvoiceSettled` event for the invoice and click **Redeliver**. `billing-svc` accepts both `pending` and previously `failed` rows (late settlement) and never credits twice.
3. **Trigger the reconciliation loop immediately:** `billing-svc` runs its reconciliation sweep immediately on startup and then every hour (pending payments < 7 days every hour; failed payments < 30 days once per 24 hours). To force an immediate sweep—including the 30-day failed-payment late-settlement pass—do a clean rollout restart:
   ```bash
   kubectl -n veritas rollout restart deploy/billing-svc
   kubectl -n veritas rollout status deploy/billing-svc --timeout=120s
   kubectl -n veritas logs deploy/billing-svc --tail=50
   ```
4. **Verify:** Confirm the logs show `premium activated` (or `late settlement completed from failed payment`) and that `veritas_billing_paid_not_credited` returns to `0`.

If `reconcile failed to credit settled payment` still repeats after a restart, inspect the exact error in `billing-svc` logs (for example, a missing subscription row or database connectivity issue) before touching anything else.

---

## 4. Reply to the customer

### English (after Premium is credited)
> Hi,
>
> We confirmed your payment and your VeritasVPN Premium time has now been added to your account. Please refresh your Account page (or reopen the app) to see your updated end date.
>
> If anything still looks wrong, reply here and we will take a second look.
>
> — VeritasVPN Support

### Español (después de acreditar Premium)
> Hola,
>
> Confirmamos tu pago y tu tiempo de VeritasVPN Premium ya fue añadido a tu cuenta. Actualiza tu página de Cuenta (o vuelve a abrir la aplicación) para ver tu nueva fecha de finalización.
>
> Si algo sigue sin verse bien, responde a este mensaje y lo revisamos de nuevo.
>
> — Soporte de VeritasVPN
