
# WebBuilder reseller integration

The FastAPI backend sends JSON to `https://webbuilderservice.dev/v1`. The storefront and admin UI use the storefront's own `/api` routes. WebBuilder routes supplier fulfillment.

For dynamic ABA QR payments, see the [KHQR PAY setup guide](KHQRPAY_SETUP.md).

## Deploy

1. Run the backend from the `backend-webbuilder` directory with Python 3.11 or later. Install dependencies with `python -m pip install -r requirements.txt`.
2. Use [.env.example](.env.example) as the server configuration template. Set `WEBBUILDER_API_KEY` in the backend service's secret environment. For local testing, use a private `backend-webbuilder/.env` file. Grant `products:read`, `balance:read`, `orders:create`, and `orders:read`.
3. Configure a durable MongoDB deployment using `MONGODB_URI` and `MONGODB_DB_NAME`. The enabled integration requires MongoDB and uses majority, journaled writes. Run the initial startup against an empty database with one worker before scaling. Point every replica of this service at the same database so they share the request budget and fulfillment queue. Keep host clocks synchronized. Use a dedicated outbound budget for this integration if you also run other services that use the same API key or egress IP.
4. Configure a strong random `JWT_SECRET`, a strong `ADMIN_PASSWORD`, `ADMIN_EMAIL`, `NODE_ENV=production`, and the production storefront origin in `CLIENT_URL` and `CORS_ORIGINS`. `ADMIN_PASSWORD` is used at initial seed. For an existing database, rotate the existing admin's bcrypt password hash through your administrator provisioning process before launch. Changing only `ADMIN_PASSWORD` does not update an existing user.
5. If you accept KHQR, set `KHQR_PAYMENT_PAYLOAD` to the bank-issued, open-amount USD merchant QR payload. The customer sees the exact amount due and sends the order ID and bank transaction reference to your support team. An administrator verifies the USD transaction in the merchant account and records it from the Admin Orders page. Wallet purchases and simulated wallet credits are disabled for live checkout.
6. Launch with `python -m uvicorn app.main:app --host 127.0.0.1 --port 5000 --no-proxy-headers` behind your HTTPS reverse proxy. Route storefront `/api` calls to this service. Redact authorization headers and keep request-body capture off in proxy logs, tracing, and error monitoring.

If the existing storefront already serves uploaded banners, mount its upload storage at `backend-webbuilder/uploads`.

## Admin access

Set `ADMIN_OWNER_EMAIL` to the email of your existing main admin account. Set `ADMIN_ALLOWED_IPS` to comma-separated trusted IP addresses or CIDRs for bootstrap access. Local development defaults to loopback. Production denies access until an address is configured or granted through an invite.

Leave Uvicorn proxy-header handling disabled and keep the backend private to your reverse proxy. Set `ADMIN_TRUSTED_PROXIES` to the proxy's backend-facing addresses. The proxy must overwrite `X-Forwarded-For` with the single client address it verified, or omit the header for direct loopback testing. For a single Nginx edge these two directives suffice for client IP forwarding.

```nginx
proxy_set_header Forwarded "";
proxy_set_header X-Forwarded-For $remote_addr;
```

Sign in at `/admin/login`. The main admin can open `/admin/settings`, add a separate admin account, and create a 15-minute access link for that account. Send the link privately and have the recipient open it on the network they will use to log in. The first valid claim stores the browser's server-observed address. The link grants IP access only. The administrator still signs in with their email and password. Shared access requires a storefront URL the recipient can reach.

Admin sessions are valid for up to eight hours and are tied to the sign-in IP. A client whose IP is denied is sent to the storefront homepage. The API independently enforces IP and admin-session checks.

## Migrate and map packages

The [startup migration](app/services/fulfillment.py) creates the fulfillment queue and webhook inbox indexes, unique indexes for upstream order IDs, checkout proofs, and bank payment references, and a TTL index for expired verifications. Legacy order records require no backfill. Handle historical orders through your existing reconciliation workflow. Review their payment and supplier history before taking action.

Use an authenticated administrator session for these endpoints.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/admin/supplier` | Check available and reserved balance in integer cents and inspect the synced catalog. |
| `POST /api/admin/supplier/sync` | Refresh the published catalog immediately. |
| `PUT /api/admin/packages/{game_slug}/{package_id}/supplier` | Link a local package to the WebBuilder product. |
| `POST /api/orders/{order_id}/confirm-payment` | Record a verified bank transaction and queue fulfillment. |
| `POST /api/admin/orders/{order_id}/resume-fulfillment` | Resume eligible orders after resolving a provider error. |
| `POST /api/admin/orders/{order_id}/reconcile-review` | Request one status lookup after WebBuilder support resolves manual review. |

For package mapping, send `{"productId":"exact-published-id"}` using the ID and JSON type returned by the catalog. Confirm the package quantity, region, and zone requirement. Map each local package explicitly. Checkout is available for mapped, orderable USD products. Local package prices and promotions determine the retail total, and the order snapshots the WebBuilder cost and the retail total separately.

For bank confirmation by API, send `{"bankReference":"merchant-transaction-id","amountCents":199}` with the confirmed amount. References are stored uppercase and can only be applied to one order. If the payment is late, verify it against the order and follow your merchant support process before recording it.

## G2Bulk account

Set `G2BULK_API_KEY` in the backend environment. The existing preview reads `backend/.env`. The standalone backend reads its own `.env`. Restart the backend after replacing a key, then use **Admin → Profit & Wallet → G2Bulk Supplier → Check connection**. This check reads only the account balance. The storefront's package mappings and fulfillment continue to use WebBuilder. [G2Bulk Account API](https://api.g2bulk.com/docs)

## Fulfillment and recovery

Player verification returns a 10-minute checkout proof tied to the player, game, region, and customer session. When WebBuilder supplies a game code and region, customers can use the proof to choose another package in that scope. Checkout checks the displayed price against the current package total. A repeat checkout for the same purchase returns the existing local order. MongoDB stores the exact upstream JSON bytes, SHA-256 hash, price snapshot, stable idempotency key, upstream order ID once known, and last upstream status.

The worker attempts catalog refresh before the hourly expiry and refreshes before using a stale catalog. It shares a conservative budget of about 109 outbound requests per minute across service replicas. The worker polls intermediate orders after 2, 4, 8, and then 15 seconds. Timeouts and HTTP 503 or 429 retry with backoff and jitter. HTTP 429 also sets a shared cooldown using `Retry-After`. Creation retries send the stored bytes and key. Only `succeeded` records delivery. `failed` ends supplier fulfillment and WebBuilder releases its reservation. Any customer payment resolution uses your bank support workflow.

| Issue | Operator action |
| --- | --- |
| `invalid_request` | Inspect the request and consult WebBuilder before taking further action on the paid order. |
| `invalid_credentials` | Replace the backend key and restart the backend workers, then resume affected orders. |
| `forbidden` | Ask the administrator to check scopes, account status, or spending limits. Resume once resolved. |
| `not_found` or `mapping_conflict` | Refresh the catalog and verify the exact mapping, ownership, and player fields as applicable. Resume after confirming the saved request is valid. |
| `insufficient_balance` | Check available and reserved balances and restore sufficient funds before resuming. |
| `idempotency_conflict`, unexpected response, or conflicting final statuses | Use the saved reference and upstream order ID, if available, to reconcile with WebBuilder support. Preserve the original order and key. |
| `manual_review` | Keep the customer order pending. Contact WebBuilder support with the local reference and WebBuilder order ID. A signed final webhook can resolve it, or an administrator can request a single reconciliation lookup after support confirms the outcome. |

Monitor backend error logs for paused or conflicting orders. They include the local order ID and a fixed issue code.

## Optional webhook

Set `WEBBUILDER_WEBHOOK_SECRET` on the backend and configure the provider callback to `https://<storefront-host>/api/webhooks/webbuilder`. Until you have confirmed the provider's event format, leave the signing secret blank and use polling.

The receiver expects `X-WebBuilder-Event` as the unique event ID, `X-WebBuilder-Timestamp` as Unix seconds, and `X-WebBuilder-Signature` as the hex HMAC-SHA256 digest, optionally prefixed by `sha256=`. The signed bytes are the ASCII timestamp, a period, and the exact request body. The UTC time window is five minutes. The body provides the event type in `type` or `event`, and the order ID in `data.order_id`, `data.id`, or a corresponding top-level field. Accepted event types are `order.succeeded`, `order.failed`, and `order.manual_review`.

A successful response acknowledges the durable event record. If the event arrives before the order-create response, the worker retains it until it can match the upstream order ID. Webhook retries with the same event ID and bytes are acknowledged idempotently. Automatic polling remains enabled for intermediate orders.

## Verify before launch

Run the offline tests from `backend-webbuilder`.

```powershell
python -m pip install -r requirements-test.txt
python -m unittest discover -s tests -v
```

Tests exercise the FastAPI routes, HTTP transport, and MongoDB selectors using mock implementations. The supplied contract does not specify complete response envelopes or webhook header encoding. Before enabling live checkout, confirm the catalog, player verification, order responses, and any enabled webhook headers with WebBuilder using staging credentials injected on the server. Run an authorized test purchase against staging and verify that only a supplier success marks it delivered.
