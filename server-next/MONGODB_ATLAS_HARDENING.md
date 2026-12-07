# MongoDB Atlas production hardening

## App database identity

Create a dedicated Atlas database user for the application. Give it only the built-in `readWrite` role on `ego_topup`; do not use `atlasAdmin`, `readWriteAnyDatabase`, or an account used by a person. Store that user's URI in server-only `MONGODB_URI` and set `MONGODB_DB_NAME=ego_topup` in the Vercel project. The application enables TLS for remote MongoDB hosts.

Use a unique randomly generated password with at least 32 characters. Percent-encode reserved characters in the URI username/password. Rotate it by creating a replacement database user, updating the Vercel environment variable, redeploying, confirming the connection, then removing the old user. Never put either Mongo URI in a `NEXT_PUBLIC_` variable.

## Append-only audit database

Production requires a separate `MONGODB_AUDIT_URI` and `MONGODB_AUDIT_DB_NAME=ego_topup_audit`. Create the database, collection, and indexes once with a privileged migration/admin identity:

```javascript
use ego_topup_audit
db.createCollection("TransactionLog")
db.TransactionLog.createIndex({ eventId: 1 }, { unique: true, name: "uniq_transaction_log_event_id" })
db.TransactionLog.createIndex({ createdAt: -1 }, { name: "transaction_log_created_at" })
db.TransactionLog.createIndex({ orderId: 1, createdAt: -1 }, { name: "transaction_log_order_id" })
```

Create an Atlas custom database role with only the `insert` action on `ego_topup_audit.TransactionLog`, then create a separate database user with only that role. Put that user's URI in `MONGODB_AUDIT_URI`. The normal app user has no role on the audit database, and the audit writer cannot read, update, or delete log records. Do not reuse the migration/admin credential in Vercel.

The app records keyed HMAC fingerprints of supplier request/response bodies, HTTP outcomes and timing, and verified payment status/amount metadata. It omits authorization headers, raw supplier responses, player IDs, and payment secrets. The HMAC uses the server-only `JWT_SECRET` (or `MONGODB_AUDIT_HASH_KEY` if configured). The code currently has no wallet balance mutation or manual admin wallet top-up operation; if one is added, it must append a `balance_change` or `admin_topup` event before reporting success. Do not grant the app's audit credential update/delete permissions.

## Network, backup, and audit controls

- Prefer a private network path or a backend with fixed egress IP so Atlas can use a narrow Network Access allowlist. Standard Vercel serverless egress may be dynamic; if you must allow `0.0.0.0/0`, keep TLS enabled, use the dedicated least-privilege users and long unique passwords, and rotate credentials regularly. A fixed-egress proxy/VPS is an infrastructure option; it is not configured by this local change.
- Enable Atlas automated backups (and point-in-time recovery if available on the selected tier). Periodically test restoring to a separate cluster.
- Enable Atlas database auditing if your cluster tier supports it, and retain/export audit logs outside the production database. App-level `TransactionLog` helps with business events but does not replace Atlas auditing or backups.
- Atlas IP access lists do not replace database authentication. Remove stale IP entries and database users.

## Mongoose note

This backend uses the official MongoDB Node.js driver, not Mongoose, so `mongoose.set("sanitizeFilter", true)` has no effect. Route inputs are validated with Zod and database filters are built from validated scalar values. Keep that pattern for new endpoints; do not spread client-provided objects into MongoDB filters or update operators.
