import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createOperationClient } from './operation-client.mjs';
import { createPosOperations } from './pos-adapter.mjs';

const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object'
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
const receipt = op => ({ status: 'committed', operationId: op.operationId, replayed: true,
  intent: createHash('sha256').update(JSON.stringify(canonical(op))).digest('hex'),
  revisions: Object.fromEntries(Object.entries(op.expected).map(([s, r]) => [s, r + 1])) });
const key = 'isolated-inventory-operation-v1';
function setup(transport) {
  const values = new Map();
  const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
  let ids = 0;
  const make = () => createOperationClient({ storage, transport, newId: () => `op-${++ids}` });
  return { storage, make, ids: () => ids };
}
const input = { action: 'pos', sourceId: 'sale', expected: { tshirt: 2 }, lines: [{ quantity: 1 }] };

test('transport mutation cannot substitute another intent and erase the saved POS operation', async () => {
  const f = setup(async op => { op.sourceId = 'other-sale'; return receipt(op); });
  const c = f.make();
  await assert.rejects(c.submit(input), /result-mismatch/);
  assert.equal(c.pending().sourceId, 'sale');
});

test('late matching receipt cannot erase a different pending operation', async () => {
  const f = setup(async op => {
    f.storage.setItem(key, JSON.stringify({ ...op, operationId: 'newer-operation' }));
    return receipt(op);
  });
  const c = f.make();
  await assert.rejects(c.submit(input), /pending-operation-changed/);
  assert.equal(c.pending().operationId, 'newer-operation');
});

test('POS reload keeps UNKNOWN and 409, recovers original ID before accepting cancellation', async () => {
  const calls = []; let mode = 'lost';
  const f = setup(async (op, options) => {
    calls.push({ op, options });
    if (mode === 'lost') throw Error('lost-response');
    if (mode === 'unknown') return { status: 'unknown', operationId: op.operationId };
    if (mode === 'conflict') throw Error('409');
    return receipt(op);
  });
  const pos = createPosOperations(f.make());
  await assert.rejects(pos.commitQuickSale('sale', input.expected, input.lines), /lost/);
  const original = pos.pending();
  const reloaded = createPosOperations(f.make()); mode = 'unknown';
  assert.equal((await reloaded.voidSaleTransaction('sale', { tshirt: 3 })).status, 'unknown');
  assert.deepEqual(calls.at(-1), { op: original, options: { lookupOnly: true } });
  mode = 'conflict'; await assert.rejects(reloaded.retry(), /409/);
  assert.deepEqual(reloaded.pending(), original); assert.equal(f.ids(), 1);
  mode = 'committed'; await reloaded.lookup(); assert.equal(reloaded.pending(), null);
  await reloaded.voidSaleTransaction('sale', { tshirt: 3 });
  assert.equal(calls.at(-1).op.action, 'cancel'); assert.equal(f.ids(), 2);
});

test('same client overlapping submit stays busy and produces one operation', async () => {
  let resolve; const f = setup(op => new Promise(r => { resolve = () => r(receipt(op)); }));
  const c = f.make(), first = c.submit(input);
  assert.deepEqual(await c.submit(input), { status: 'busy' });
  resolve(); await first; assert.equal(f.ids(), 1); assert.equal(c.pending(), null);
});
