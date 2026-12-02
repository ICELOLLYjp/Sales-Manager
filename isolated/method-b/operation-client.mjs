// Test composition injects an authenticated server transport. No default URL,
// Firebase instance or direct-write fallback exists.
export function createOperationClient({ storage, transport, newId = () => crypto.randomUUID(), key = 'isolated-inventory-operation-v1' }) {
  let busy = false;
  const pending = () => JSON.parse(storage.getItem(key) || 'null');
  const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
  async function send(operation, lookupOnly) {
    const result = await transport(operation, { lookupOnly });
    if (result?.status === 'unknown' && result.operationId === operation.operationId) return result;
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical(operation))))), x => x.toString(16).padStart(2, '0')).join('');
    if (result?.status !== 'committed' || result.operationId !== operation.operationId || typeof result.replayed !== 'boolean'
      || result.intent !== digest || !result.revisions
      || Object.keys(result.revisions).sort().join() !== Object.keys(operation.expected).sort().join()
      || Object.entries(operation.expected).some(([stock, rev]) => result.revisions[stock] !== rev + 1)) throw new Error('result-mismatch');
    storage.removeItem(key);
    return result;
  }
  async function run(callback) {
    if (busy) return { status: 'busy' };
    busy = true; try { return await callback(); } finally { busy = false; }
  }
  return Object.freeze({
    pending,
    submit: input => run(async () => {
      const old = pending();
      if (old) return send(old, true);
      const operation = JSON.parse(JSON.stringify({ ...input, version: 1, operationId: newId() }));
      storage.setItem(key, JSON.stringify(operation));
      return send(operation, false);
    }),
    lookup: () => run(async () => { const old = pending(); return old ? send(old, true) : { status: 'none' }; }),
    retry: () => run(async () => { const old = pending(); return old ? send(old, false) : { status: 'none' }; })
  });
}
