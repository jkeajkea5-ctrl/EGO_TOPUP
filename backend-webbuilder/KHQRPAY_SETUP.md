# ABA KHQR checkout

EGO TOPUP uses its existing Python FastAPI backend, MongoDB, and React storefront. The backend uses its existing HTTP client to create ABA payments with KHQR PAY. The receipt displays the provider's QR and hosted checkout link. KHQR PAY handles the transfer to the ABA account linked to the configured PayWay profile. [ABA API documentation](https://khqrpay.site/aba)

## Dashboard checklist

- Open the [KHQR PAY dashboard](https://khqrpay.site/dashboard) and revoke the ABA credentials shared in chat. Create a new ABA key.
- Save your merchant ABA PayWay link on the ABA key. If you also set up a separate Bakong key for another integration, save your Bakong ID and merchant details on that key.
- Enable and copy the ABA key's webhook signing secret if you have a public HTTPS webhook endpoint. A local checkout can use status polling. [Webhook documentation](https://khqrpay.site/webhooks)

## Install and run

1. From the project root, enter the verified backend directory and install dependencies.

   ```powershell
   cd backend-webbuilder
   py -3 -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   ```

   If `.env` already exists, keep it and add the missing variables from the template. Set `MONGODB_URI`, `MONGODB_DB_NAME`, `WEBBUILDER_API_KEY`, a strong `JWT_SECRET`, a strong `ADMIN_PASSWORD`, and `KHQRPAY_API_KEY` in the backend's secret environment or its private `.env`. The existing `KHQR_PAY_ABA_API_KEY` and `KHQR_PAY_ABA_WEBHOOK_SECRET` names are accepted as aliases. Leave `KHQR_PAYMENT_PAYLOAD` blank for dynamic checkout.

2. For production, route public HTTPS traffic for `/api/webhooks/khqrpay` to FastAPI. Set `KHQRPAY_WEBHOOK_URL=https://your-domain.example/api/webhooks/khqrpay` and `KHQRPAY_WEBHOOK_SECRET` to the signing secret for the same ABA key. For local polling, leave the webhook URL blank. Set `CLIENT_URL` and `CORS_ORIGINS` to the storefront origins you use. MongoDB indexes are created on startup.

3. Start the backend on port 5001.

   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 5001 --no-proxy-headers
   ```

4. In a second terminal, start the storefront.

   ```powershell
   cd frontend
   npm.cmd ci
   $env:EGO_API_PROXY_TARGET = "http://127.0.0.1:5001"
   npm.cmd run dev
   ```

   Open [Free Fire checkout](http://127.0.0.1:5173/games/free-fire), verify a player, and select a mapped package. Buy Now opens a receipt with the ABA QR and payment status. The receipt can be reopened while ABA confirms payment. On production, serve the built frontend and send its same-origin `/api` requests to FastAPI.

## Test a $0.01 payment

Run these commands from `backend-webbuilder` with the rotated ABA key configured. This test creates a real payment for your linked merchant account through KHQR PAY. It creates no storefront order and therefore incurs no WebBuilder fulfillment charge.

```powershell
$reference = "aba-test-" + [guid]::NewGuid().ToString("N")
.\.venv\Scripts\python.exe -m app.khqr_smoke --create $reference
```

Open the printed hosted checkout URL, scan the QR, confirm **USD 0.01** in ABA Mobile, and pay. Keep the same reference if the create request times out. Use the printed payment ID to check status, leaving at least three seconds between checks. ABA confirmation can take time. [Payment status documentation](https://khqrpay.site/status)

```powershell
$paymentId = Read-Host "12-digit payment ID"
.\.venv\Scripts\python.exe -m app.khqr_smoke --check $paymentId
```

Expect `Paid` once ABA settles. Run the offline suite to test the storefront payment and fulfillment handoff without spending money.

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-test.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## Payment handling

A checkout keeps the server-verified USD amount. Each QR attempt has a saved idempotency key derived from its order ID and attempt number. A retry reuses the same attempt and request data. Once KHQR PAY confirms that the QR expired or failed, the customer can request a replacement. KHQR PAY assigns a ten-minute lifetime to ABA QRs. [ABA API documentation](https://khqrpay.site/aba)

The webhook verifies HMAC-SHA256 over the raw body and records the delivery ID durably before returning HTTP 204. The reconciliation worker waits three seconds between pending payment checks, with longer delays when requests fail or KHQR PAY applies a rate limit. The receipt refreshes payment status every three seconds. Only an exact USD amount in a verified `Paid` webhook or authenticated payment lookup marks the managed order paid and schedules WebBuilder fulfillment. A wrong amount or `UnderPaid` is flagged for review. The admin screen shows payment issues and the receipt directs the customer to support. [Webhook documentation](https://khqrpay.site/webhooks)

If a second QR for the same order later settles, the worker flags the extra payment for review. The existing fulfillment queue still allows only the original purchase to be delivered. Handle any refund through your merchant account.
