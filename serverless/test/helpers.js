// A tiny in-memory stand-in for the R2 bucket, enough for list lookups in tests.
export function memoryBucket(objects = {}) {
  const store = new Map(Object.entries(objects));
  return {
    store,
    async get(key) {
      if (!store.has(key)) return null;
      const text = store.get(key);
      return { text: async () => text, json: async () => JSON.parse(text) };
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : String(value));
    },
    async head(key) {
      return store.has(key) ? { uploaded: new Date() } : null;
    },
    async list({ prefix = '' } = {}) {
      return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
    async delete(keys) {
      for (const k of [].concat(keys)) store.delete(k);
    },
  };
}

export function streamOf(text) {
  return new Blob([text]).stream();
}
