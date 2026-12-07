import { Db, MongoClient } from "mongodb";

const globalMongo = globalThis as unknown as {
  __egoMongoClient?: MongoClient;
  __egoMongoDb?: Db;
  __egoMongoPromise?: Promise<Db>;
};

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
    const client = new MongoClient(uri, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 5000,
    });
    globalMongo.__egoMongoPromise = client.connect().then((connected) => {
      globalMongo.__egoMongoClient = connected;
      globalMongo.__egoMongoDb = connected.db(dbName);
      return globalMongo.__egoMongoDb;
    });
  }

  return globalMongo.__egoMongoPromise;
}

export function serializeDoc<T extends Record<string, unknown>>(doc: T): T {
  const out = { ...doc } as Record<string, unknown>;
  if ("_id" in out && out._id !== undefined) {
    out._id = String(out._id);
  }
  return out as T;
}
