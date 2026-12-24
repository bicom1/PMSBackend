const store = new Map();

const cacheDisabled = process.env.NODE_ENV === 'test';

export function cacheGet(key) {
  if (cacheDisabled) return undefined;
  const hit = store.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  return hit.value;
}

export function cacheSet(key, value, ttlMs = 5 * 60_000) {
  if (cacheDisabled) return value;
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

export function cacheWrap(key, ttlMs, loader) {
  if (cacheDisabled) return Promise.resolve(loader());
  const hit = cacheGet(key);
  if (hit !== undefined) return Promise.resolve(hit);
  return Promise.resolve(loader()).then((value) => cacheSet(key, value, ttlMs));
}

export function cacheInvalidate(prefix = '') {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key === prefix || key.startsWith(prefix)) store.delete(key);
  }
}

export function catalogCacheKey(scope, query = {}) {
  return `catalog:${scope}:${JSON.stringify(query || {})}`;
}
