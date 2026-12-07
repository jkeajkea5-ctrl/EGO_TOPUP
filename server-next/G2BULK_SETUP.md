# G2Bulk game supplier

Set `G2BULK_API_KEY` in `server-next/.env` for server-side G2Bulk game orders. Keep the key out of browser code and logs. Player checks and catalogues use G2Bulk's public game API; paid orders use the server key.

Free Fire player checks and orders continue through WebBuilder. Mobile Legends, PUBG Mobile, Honor of Kings, Magic Chess Go Go, 8 Ball Pool, and Telegram use G2Bulk.

In Admin → Packages, choose **Guess G2Bulk packages** to map uniquely matching supplier catalogue names and refresh their current costs. Ambiguous or missing catalogue matches are left unmapped. Packages whose selling price does not exceed the current G2Bulk cost are unavailable until their selling price is adjusted.

The sync can also be run from the project root with `node scripts/sync-g2bulk-packages.cjs --apply`. Omitting `--apply` runs a dry run. This only maps exact catalogue-name matches and does not change retail prices.

Player verification must return G2Bulk's valid status and player name. G2Bulk orders use a saved UUID idempotency key and are reconciled from the receipt status endpoint until completed or failed.
