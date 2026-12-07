import { syncStorefrontCatalog, type Supplier } from "./catalog-sync";

const HOUR_MS = 60 * 60_000;
const CHECK_MS = 5 * 60_000;
const processState = globalThis as typeof globalThis & { egoCatalogAutoSyncStarted?: boolean };

export function startCatalogAutoSync() {
  if (processState.egoCatalogAutoSyncStarted) return;
  processState.egoCatalogAutoSyncStarted = true;

  const suppliers: Supplier[] = ["g2bulk"];
  if (process.env.WEBBUILDER_API_KEY?.trim()) suppliers.push("webbuilder");

  async function run() {
    try {
      await Promise.all(suppliers.map(async (supplier) => {
        try {
          const result = await syncStorefrontCatalog(supplier, HOUR_MS);
          if (result) {
            console.info(`[catalog] ${supplier}: added ${result.added}, updated ${result.updated}, hidden ${result.hidden}`);
          }
        } catch {
          console.warn(`[catalog] ${supplier} sync failed. Retrying in five minutes.`);
        }
      }));
    } finally {
      setTimeout(run, CHECK_MS).unref();
    }
  }

  setTimeout(run, 5000).unref();
}
