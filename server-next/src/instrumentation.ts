export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.VERCEL === "1") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.TELEGRAM_BOT_TOKEN_NOTIFICATION) {
    const { startTelegramNotifications } = await import("./lib/telegram-notifications");
    startTelegramNotifications();
  }
  const enabled = process.env.CATALOG_AUTO_SYNC ?? (process.env.NODE_ENV === "development" ? "true" : "false");
  if (enabled !== "true") return;
  const { startCatalogAutoSync } = await import("./lib/catalog-auto-sync");
  startCatalogAutoSync();
}
