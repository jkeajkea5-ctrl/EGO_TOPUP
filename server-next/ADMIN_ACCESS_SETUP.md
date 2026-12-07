# Admin IP access

The Next.js API protects `/admin/*` screens through `GET /api/admin/access`, checks the IP again at admin login, and enforces the same allowlist on authenticated admin API calls. A denied page request is redirected to the storefront home page. Access fails closed in production if the request address cannot be determined.

## Configure the server

Set these values in the server environment (or the private `server-next/.env` for local development):

```dotenv
ADMIN_OWNER_EMAIL=the-existing-main-admin-email@example.com
ADMIN_ALLOWED_IPS=203.0.113.10,198.51.100.0/24
```

`ADMIN_OWNER_EMAIL` must match the email of the existing main admin account. It is the only account allowed to add administrators and issue IP enrollment links. `ADMIN_ALLOWED_IPS` accepts comma-separated IPv4/IPv6 addresses and CIDR ranges. Keep the list small and controlled. Do not place credentials or invite tokens in this file.

In local development (`NODE_ENV` other than `production`), loopback is allowed automatically. Production has no implicit IP access. Ensure `JWT_SECRET` is also set to a strong random secret and restart the Next.js service after changing environment values.

## Reverse proxy

Next.js reads a single `X-Forwarded-For` address (or `X-Real-IP` when the former is absent). The public reverse proxy must discard any client-supplied forwarding headers and write the actual client address. Do not expose the Next.js origin directly to the internet; otherwise clients could forge these headers.

For an Nginx edge proxy, use the equivalent of:

```nginx
proxy_set_header Forwarded "";
proxy_set_header X-Real-IP "";
proxy_set_header X-Forwarded-For $remote_addr;
```

If a trusted load balancer is in front of Nginx, configure Nginx's real-IP module with only that load balancer's addresses before forwarding `$remote_addr`. The application intentionally rejects comma-separated forwarding chains.

## Add an admin

1. Open `/admin/login` from an allowed address and sign in with the existing main admin account.
2. In Admin → Settings → Admin access, add the new admin with a separate password (minimum 14 characters).
3. Select that account and create an access link. The link expires in 15 minutes and can be used once. Send it privately; its token is stored only as a SHA-256 hash in MongoDB.
4. The recipient opens the link from the network they will use for admin access. This enrolls that address. They then sign in at `/admin/login` using their own account.

MongoDB automatically expires unused invitations. Claimed IP grants remain until an operator removes them from `admin_ip_invites` or restricts the address in `ADMIN_ALLOWED_IPS`. Admin API checks remain active even when a user reuses a valid login token from a different IP.
