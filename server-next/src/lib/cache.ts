type CacheEntry<T> = {
  expiresAt: number;
  value: T;
};

const globalStore = globalThis as unknown as {
  __egoCache?: Map<string, CacheEntry<unknown>>;
};

function getStore(): Map<string, CacheEntry<unknown>> {
  if (!globalStore.__egoCache) {
    globalStore.__egoCache = new Map();
  }
  return globalStore.__egoCache;
}

export function getCached<T>(key: string): T | null {
  const entry = getStore().get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    getStore().delete(key);
    return null;
  }
  return entry.value as T;
}

export function setCached<T>(key: string, value: T, ttlMs = 60_000): void {
  getStore().set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function invalidateCache(prefix?: string): void {
  const store = getStore();
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}
