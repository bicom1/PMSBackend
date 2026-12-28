const cache = new Map();
const TTL_MS = 15_000;
let generation = 0;

export function clearLandingCache() {
  generation += 1;
  cache.clear();
}

function keyFor(actor, kind) {
  return JSON.stringify([
    kind,
    String(actor._id),
    actor.role,
    (actor.departments || []).map(String),
  ]);
}

export function cachedLanding(actor, kind, loader) {
  // Tests reset and modify the database directly between requests.
  if (process.env.NODE_ENV === 'test') return Promise.resolve().then(loader);

  const key = keyFor(actor, kind);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;

  const startedGeneration = generation;
  const entry = { expiresAt: Date.now() + TTL_MS, promise: null };
  entry.promise = Promise.resolve().then(loader).catch((error) => {
    if (cache.get(key) === entry) cache.delete(key);
    throw error;
  });
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  cache.set(key, entry);
  entry.promise.then(() => {
    if (startedGeneration !== generation && cache.get(key) === entry) cache.delete(key);
  }, () => {});
  return entry.promise;
}
