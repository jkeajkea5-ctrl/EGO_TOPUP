import { Db, MongoClient } from "mongodb";

const globalMongo = globalThis as unknown as {
  __egoMongoClient?: MongoClient;
  __egoMongoDb?: Db;
  __egoMongoPromise?: Promise<Db>;
  __egoAuditClient?: MongoClient;
  __egoAuditDb?: Db;
  __egoAuditPromise?: Promise<Db>;
};

function tlsForMongoUri(uri: string): boolean {
  let parsed: URL;
  try { parsed = new URL(uri); } catch { throw new Error("MongoDB URI is invalid"); }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (local) return false;
  const tlsDisabled = [parsed.searchParams.get("tls"), parsed.searchParams.get("ssl")]
    .some((value) => value?.toLowerCase() === "false");
  const validationDisabled = ["tlsInsecure", "tlsAllowInvalidCertificates", "tlsAllowInvalidHostnames"]
    .some((key) => parsed.searchParams.get(key)?.toLowerCase() === "true");
  if (tlsDisabled || validationDisabled) throw new Error("Remote MongoDB connections must use TLS with certificate validation");
  return true;
}

export async function getDb(): Promise<Db> {
  if (globalMongo.__egoMongoDb) {
    return globalMongo.__egoMongoDb;
  }

  if (!globalMongo.__egoMongoPromise) {
    const uri = (process.env.MONGODB_URI || "").trim();
    const dbName = (process.env.MONGODB_DB_NAME || "ego_topup").trim();
    if (!uri) {
      throw new Error("MONGODB_URI is not configured in server-next/.env");
    }
    if (!/^[A-Za-z0-9_-]{1,63}$/.test(dbName)) {
      throw new Error("MONGODB_DB_NAME is invalid");
    }
    const tls = tlsForMongoUri(uri);
    const client = new MongoClient(uri, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 5000,
      tls,
    });
    globalMongo.__egoMongoPromise = client.connect().then(async (connected) => {
      globalMongo.__egoMongoClient = connected;
      globalMongo.__egoMongoDb = connected.db(dbName);
      // Keep gateway transaction IDs globally unique while allowing legacy orders
      // that have no recorded gateway transaction yet.
      await Promise.all([
        globalMongo.__egoMongoDb.collection("orders").createIndex(
          { paymentTxnId: 1 },
          { name: "uniq_payment_txn_id", unique: true, partialFilterExpression: { paymentTxnId: { $type: "string" } } },
        ),
        globalMongo.__egoMongoDb.collection("khqr_webhook_events").createIndex(
          { deliveryId: 1 }, { name: "uniq_khqr_delivery_id", unique: true },
        ),
      ]);
      return globalMongo.__egoMongoDb;
    }).catch(async (error) => {
      globalMongo.__egoMongoPromise = undefined;
      await client.close().catch(() => {});
      throw error;
    });
  }

  return globalMongo.__egoMongoPromise;
}

export async function getAuditDb(): Promise<Db> {
  if (globalMongo.__egoAuditDb) return globalMongo.__egoAuditDb;
  const uri = (process.env.MONGODB_AUDIT_URI || "").trim();
  if (!uri) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("MONGODB_AUDIT_URI must use an insert-only audit database credential in production");
    }
    return getDb();
  }
  if (!globalMongo.__egoAuditPromise) {
    const dbName = (process.env.MONGODB_AUDIT_DB_NAME || "ego_topup_audit").trim();
    if (!/^[A-Za-z0-9_-]{1,63}$/.test(dbName)) throw new Error("MONGODB_AUDIT_DB_NAME is invalid");
    const tls = tlsForMongoUri(uri);
    const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 5000, tls });
    globalMongo.__egoAuditPromise = client.connect().then((connected) => {
      globalMongo.__egoAuditClient = connected;
      globalMongo.__egoAuditDb = connected.db(dbName);
      return globalMongo.__egoAuditDb;
    }).catch(async (error) => {
      globalMongo.__egoAuditPromise = undefined;
      await client.close().catch(() => {});
      throw error;
    });
  }
  return globalMongo.__egoAuditPromise;
}

export function serializeDoc<T extends Record<string, unknown>>(doc: T): T {
  const out = { ...doc } as Record<string, unknown>;
  if ("_id" in out && out._id !== undefined) {
    out._id = String(out._id);
  }
  return out as T;
}
