import { createOperationClient } from './operation-client.mjs';
import { createPosOperations } from './pos-adapter.mjs';

// Explicit composition only: no URL, Firebase, writer or browser registration.
// Supply navigator.locks and localStorage from the same secure origin. Every
// participating tab must use the same key. This is not a server authority fence.
export function createLockedPosClient({ locks, storage, transport, key, newId }) {
  if (!locks || typeof locks.request !== 'function' || typeof key !== 'string' || !key.trim()) {
    throw new Error('shared-pos-lock-required');
  }
  const client = createOperationClient({ storage, transport, key, newId });
  const run = action => locks.request(`icelolly-pos:${key}`, { mode: 'exclusive' }, action);
  const operations = createPosOperations(Object.freeze({
    pending: client.pending,
    // Clone at invocation: queued caller mutation must not change the sale.
    submit: input => { const saved = structuredClone(input); return run(() => client.submit(saved)); },
    lookup: () => run(() => client.lookup()),
    retry: () => run(() => client.retry())
  }));
  return Object.freeze({
    ...operations,
    // Prepare and submit under the same lock. The resolver is read-only and
    // must use the authenticated server's trusted staging, not local stock.
    submitPrepared: prepare => run(async () => {
      const previous = client.pending();
      if (previous) {
        return {status: 'existing-operation', sourceId: previous.sourceId, action: previous.action, result: await client.lookup()};
      }
      const intent = await prepare();
      return client.submit(intent);
    })
  });
}
