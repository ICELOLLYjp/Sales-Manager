import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { runtime, PROJECT } from './runtime.mjs';
import { hash, editInventory } from './inventory.mjs';
import { commitmentId, produceReservation } from './reservations.mjs';
import { executeOperation, OPERATIONS_ACTOR } from './operations.mjs';
import { createOperationClient } from './operation-client.mjs';
import { createPosOperations } from './pos-adapter.mjs';
import { createTshirtOperations } from '../../../T-shirts-Stock/isolated/operations-adapter.mjs';
import { createAccessoryOperations } from '../../../Accessories/isolated/operations-adapter.mjs';

let rt, env, token, ecToken;
const sku = { bodyId: 'b', designId: 'd', colorId: 'c', sizeId: 's' };
const accessorySku = { designId: 'a', quantityField: 'piercing' };
const tshirtLine = (quantity = 2) => ({ stock: 'tshirt', sku, expectedQuantity: 8, quantity });
const accessoryLine = (quantity = 1) => ({ stock: 'accessory', sku: accessorySku, expectedQuantity: 7, quantity });
const path = s => s === 'tshirt' ? 'tshirtStock/master' : 'accessoryStock/shared';
const read = async s => (await rt.db.doc(path(s)).get()).data();
const op = (extra = {}) => ({ version: 1, operationId: 'operation', sourceId: 'sale', action: 'pos', expected: { tshirt: 0, accessory: 0 }, lines: [tshirtLine(), accessoryLine()], ...extra });
const call = (input = op(), options) => executeOperation(rt, token, input, options);
const eventHold = (stock, sku, quantity) => ({ id: commitmentId({ kind: 'event', source: { namespace: 'session', documentId: 'session', lineId: hash({ stock, sku }) }, stock, sku }), kind: 'event', state: 'confirmed', sku, quantity });
async function checkpoint(s, data) {
  await rt.db.doc(path(s)).set(data);
  await rt.db.doc(`inventoryReservationAuthorities/${s}`).set({ schema: 'reservation-authority-v1', path: path(s), ledgerHash: hash(data.inventoryReservations), ecComplete: true, eventComplete: true, reconciliationId: 'fixture-only', reconciledAt: Timestamp.now() });
}
async function stage(input = op()) {
  await rt.db.doc(`salesTransactions/${input.sourceId}`).set({ status: 'isolated_pending', sessionId: 'session', inventoryLines: input.lines, netAmount: 1234, currency: 'JPY', keep: 'native-field' });
}
async function login(uid, kind) {
  await rt.auth.createUser({ uid, email: `${uid}@example.test`, emailVerified: true, password: 'fixture-password' });
  await rt.auth.setCustomUserClaims(uid, { inventoryProducer: kind });
  const r = await fetch('http://127.0.0.1:9098/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${uid}@example.test`, password: 'fixture-password', returnSecureToken: true }) });
  assert.equal(r.status, 200); return (await r.json()).idToken;
}
before(async () => {
  rt = runtime();
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host: '127.0.0.1', port: 8087, rules: await fs.readFile(new URL('./firestore.rules', import.meta.url), 'utf8') } });
  await fetch(`http://127.0.0.1:9098/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  token = await login(OPERATIONS_ACTOR, 'operations'); ecToken = await login('fixture-ec-producer', 'ec');
});
beforeEach(async () => {
  await env.clearFirestore();
  const ledger = entries => ({ schema: 'inventory-reservations-v1', complete: true, entries });
  await checkpoint('tshirt', { inventoryRevision: 0, inventoryReservationAuthority: 1, inventoryReservations: ledger([eventHold('tshirt', sku, 4)]), inventory_v2: { b: { d: { c: { s: { qty: 8 }, m: { qty: null } } } } }, blank_stock: { b: { c: { s: { qty: 5 } } } }, blank_orders: { b: { c: { s: { qty: 3 } } } }, print_sheets: { d: { qty: 5, subQty: 5 } }, sheet_settings: { d: { subEnabled: true } }, production_tasks: { task: { id: 'task', ...sku, qty: 2, method: 'inhouse', purpose: 'stock' } } });
  await checkpoint('accessory', { inventoryRevision: 0, inventoryReservationAuthority: 1, inventoryReservations: ledger([eventHold('accessory', accessorySku, 3)]), designs: [{ id: 'a', piercing: 7, earring: null, name: 'keep' }] });
  await rt.db.doc('products/tshirt').set({ productionMethods: { d: 'sheet' } });
  await rt.db.doc('salesSessions/session').set({ status: 'open', keep: 'native-session' }); await stage();
});
after(async () => { await env?.cleanup(); await rt?.close(); });
async function unchanged() {
  assert.equal((await read('tshirt')).inventoryRevision, 0); assert.equal((await read('accessory')).inventoryRevision, 0);
  assert.equal((await rt.db.collection('inventoryWriteReceipts').get()).size, 0);
  assert.equal((await rt.db.collection('inventoryMovements').get()).size, 0);
}

test('N01 mixed POS commits all lines, event holds, native sale and one receipt', async () => {
  await call(); const t = await read('tshirt'), a = await read('accessory');
  assert.equal(t.inventory_v2.b.d.c.s.qty, 6); assert.equal(a.designs[0].piercing, 6);
  assert.equal(t.inventoryReservations.entries[0].quantity, 2); assert.equal(a.inventoryReservations.entries[0].quantity, 2);
  const sale = (await rt.db.doc('salesTransactions/sale').get()).data();
  assert.equal(sale.status, 'completed'); assert.equal(sale.netAmount, 1234); assert.equal(sale.keep, 'native-field');
  assert.equal((await rt.db.collection('inventoryWriteReceipts').get()).size, 1);
});
test('N02 duplicate SKU lines aggregate once without overwriting earlier decrements', async () => {
  const input = op({ lines: [tshirtLine(1), tshirtLine(2), accessoryLine()] }); await stage(input); await call(input);
  assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 5); assert.equal((await read('tshirt')).inventoryRevision, 1);
});
test('N03 last line shortage rolls back all stocks, business records and receipts', async () => {
  const input = op({ lines: [tshirtLine(), accessoryLine(8)] }); await stage(input);
  await assert.rejects(call(input), { code: 'insufficient-event-hold' }); await unchanged();
  assert.equal((await rt.db.doc('salesTransactions/sale').get()).data().status, 'isolated_pending');
});
test('N04 incomplete sale list is rejected before any effect', async () => {
  await assert.rejects(call(op({ expected: { tshirt: 0 }, lines: [tshirtLine()] })), { code: 'complete-sale-required' }); await unchanged();
});
test('N05 parallel POS sales commit only one stale revision; no oversell', async () => {
  const other = op({ operationId: 'other', sourceId: 'other-sale' }); await stage(other);
  const results = await Promise.allSettled([call(), call(other)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'inventory-conflict');
  assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 6);
});
test('N06 lost reply, restart and duplicate delivery replay one result', async () => {
  await call(); await rt.close(); rt = runtime();
  const results = await Promise.all([call(), call()]); assert.ok(results.every(r => r.replayed));
  assert.equal((await read('tshirt')).inventoryRevision, 1);
});
test('N07 cancellation restores original quantities and holds exactly once', async () => {
  await call(); const cancel = op({ action: 'cancel', operationId: 'cancel', expected: { tshirt: 1, accessory: 1 }, lines: [] });
  await call(cancel); await call(cancel);
  assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 8); assert.equal((await read('tshirt')).inventoryReservations.entries[0].quantity, 4);
  await assert.rejects(call({ ...cancel, operationId: 'again', expected: { tshirt: 2, accessory: 2 } }), { code: 'source-already-committed' });
});
test('N08 manual count respects outstanding EC and event floors', async () => {
  await assert.rejects(call(op({ action: 'manual', expected: { tshirt: 0 }, lines: [tshirtLine(3)] })), { code: 'reserved-stock-floor' }); await unchanged();
  await call(op({ action: 'count', expected: { tshirt: 0 }, lines: [tshirtLine(4)] }));
  assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 4);
});
test('N09 production atomically consumes blank/main/sub sheets, removes task and adds finished', async () => {
  await call(op({ action: 'production', sourceId: 'task', expected: { tshirt: 0 }, lines: [] }));
  const d = await read('tshirt'); assert.equal(d.blank_stock.b.c.s.qty, 3); assert.equal(d.print_sheets.d.qty, 3); assert.equal(d.print_sheets.d.subQty, 3);
  assert.equal(d.inventory_v2.b.d.c.s.qty, 10); assert.deepEqual(d.production_tasks, {});
});
test('N10 customer-order production never adds finished inventory', async () => {
  await rt.db.doc(path('tshirt')).update({ 'production_tasks.task.purpose': 'order' });
  await call(op({ action: 'production', sourceId: 'task', expected: { tshirt: 0 }, lines: [] }));
  assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 8); assert.equal((await read('tshirt')).blank_stock.b.c.s.qty, 3);
});
test('N11 insufficient or unknown material preserves task and all inventory', async () => {
  for (const qty of [1, null]) {
    await rt.db.doc(path('tshirt')).update({ 'print_sheets.d.subQty': qty });
    await assert.rejects(call(op({ action: 'production', sourceId: 'task', expected: { tshirt: 0 }, lines: [] })));
    await unchanged(); assert.ok((await read('tshirt')).production_tasks.task); assert.equal((await read('tshirt')).blank_stock.b.c.s.qty, 5);
  }
});
test('N12 receipt consumes only selected order and adds blank stock once', async () => {
  const input = op({ action: 'receipt', sourceId: 'delivery', expected: { tshirt: 0 }, lines: [{ bodyId: 'b', colorId: 'c', sizeId: 's', quantity: 3 }] });
  await call(input); await call(input); const d = await read('tshirt');
  assert.equal(d.blank_stock.b.c.s.qty, 8); assert.equal(d.blank_orders.b.c.s.qty, 0); assert.equal(d.inventory_v2.b.d.c.s.qty, 8);
});
test('N13 UNKNOWN and missing SKU remain unknown; never coerce to zero', async () => {
  for (const sizeId of ['m', 'missing']) {
    await assert.rejects(call(op({ action: 'count', expected: { tshirt: 0 }, lines: [{ ...tshirtLine(0), sku: { ...sku, sizeId }, expectedQuantity: 0 }] })));
  }
  await unchanged(); assert.equal((await read('tshirt')).inventory_v2.b.d.c.m.qty, null);
});
test('N14 old browser writers denied by existing isolated Rules for all paths', async () => {
  const db = env.authenticatedContext('fixture-business', { email_verified: true }).firestore();
  for (const p of [path('tshirt'), path('accessory'), 'salesTransactions/old', 'inventoryWriteReceipts/old', 'inventoryReservationAuthorities/tshirt']) await assertFails(setDoc(doc(db, p), { forged: true }));
  await unchanged();
});
test('N15 auth rejects wrong producer and malformed token without writes', async () => {
  for (const value of [ecToken, 'invalid']) await assert.rejects(executeOperation(rt, value, op()));
  await unchanged();
});
test('N16 missing authority blocks fresh writes and receipt lookup', async () => {
  await call(); await rt.db.doc('inventoryReservationAuthorities/tshirt').delete();
  await assert.rejects(call(op(), { lookupOnly: true }), { code: 'reservation-authority-required' });
});
test('N17 commit failure rolls back sale, holds, materials and receipt together', async () => {
  const db = { projectId: PROJECT, doc: p => rt.db.doc(p), runTransaction: fn => rt.db.runTransaction(tx => fn(new Proxy(tx, { get(t, k) { if (k === 'create') return () => { throw new Error('injected-failure'); }; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } }))) };
  await assert.rejects(executeOperation({ ...rt, db }, token, op()), /injected-failure/); await unchanged();
});
test('N18 EC producer and POS share revision and cannot silently overwrite holds', async () => {
  const ec = { version: 1, operationId: 'ec', stock: 'tshirt', sku, expectedRevision: 0, expectedQuantity: 8, quantity: 4, kind: 'ec', source: { namespace: 'fixture', documentId: 'order', lineId: 'line' }, action: 'hold' };
  const results = await Promise.allSettled([call(), produceReservation(rt, ecToken, ec)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const d = await read('tshirt'); assert.ok(d.inventory_v2.b.d.c.s.qty >= d.inventoryReservations.entries.reduce((n, e) => n + e.quantity, 0));
});
test('N19 existing manual writer competes on same canonical revision', async () => {
  const results = await Promise.allSettled([call(), editInventory(rt.db, 'fixture-business', { version: 1, operationId: 'manual-old-api', stock: 'tshirt', sku, expectedRevision: 0, expectedQuantity: 8, quantity: 7 })]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
});
function client(transport = (o, opts) => executeOperation(rt, token, o, opts), id = 'client-operation') {
  const map = new Map(), storage = { getItem: k => map.get(k), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  return { storage, make: () => createOperationClient({ storage, transport, newId: () => id }) };
}
test('N20 actual cross-app adapters use shared writer and keep unrelated UNKNOWN', async () => {
  const tc = createTshirtOperations(client().make()); await tc.manual('manual', 0, sku, 8, 7);
  const ac = createAccessoryOperations(client().make());
  // Separate clients must also have globally unique IDs; this collision fails closed.
  await assert.rejects(ac.manual('manual', 0, accessorySku, 7, 6), { code: 'operation-id-conflict' });
  await createAccessoryOperations(client(undefined, 'accessory-client').make()).manual('manual', 0, accessorySku, 7, 6);
  assert.equal((await read('accessory')).designs[0].piercing, 6);
  assert.equal((await read('accessory')).designs[0].earring, null);
});
test('N21 pending intent survives UNKNOWN, retry conflict and reload', async () => {
  let mode = 'lost';
  const c = client(async (o, options) => {
    if (mode === 'lost') { mode = 'unknown'; throw new Error('response-lost'); }
    if (mode === 'unknown') return { status: 'unknown', operationId: o.operationId };
    throw new ApiErrorForTest();
  });
  const first = c.make(); await assert.rejects(first.submit(op()), /response-lost/);
  const saved = first.pending(), reloaded = c.make(); assert.equal((await reloaded.lookup()).status, 'unknown');
  mode = 'conflict'; await assert.rejects(reloaded.retry()); assert.deepEqual(reloaded.pending(), saved); await unchanged();
});
class ApiErrorForTest extends Error { constructor() { super('inventory-conflict'); this.code = 'inventory-conflict'; } }
test('N22 client recovers committed lost reply using original operation ID', async () => {
  let first = true;
  const c = client(async (o, opts) => { const r = await executeOperation(rt, token, o, opts); if (first) { first = false; throw new Error('lost'); } return r; });
  await assert.rejects(c.make().submit(op()), /lost/); const restored = c.make();
  assert.equal((await restored.lookup()).replayed, true); assert.equal(restored.pending(), null); assert.equal((await read('tshirt')).inventoryRevision, 1);
});
test('N23 production and receipt cross-app facades reach the same transaction writer', async () => {
  await createTshirtOperations(client(undefined, 'production-client').make()).completeProductionTask('task', 0);
  await createTshirtOperations(client(undefined, 'receipt-client').make()).receiveSelectedBodyOrders('delivery', 1, [{ bodyId: 'b', colorId: 'c', sizeId: 's', quantity: 3 }]);
  const d = await read('tshirt'); assert.equal(d.inventory_v2.b.d.c.s.qty, 10); assert.equal(d.blank_stock.b.c.s.qty, 6); assert.equal(d.inventoryRevision, 2);
});
test('N24 POS facade and cancellation retain complete sale and native fields', async () => {
  await createPosOperations(client(undefined, 'pos-client').make()).commitQuickSale('sale', op().expected, op().lines);
  await createPosOperations(client(undefined, 'void-client').make()).voidSaleTransaction('sale', { tshirt: 1, accessory: 1 });
  assert.equal((await read('accessory')).designs[0].piercing, 7); assert.equal((await rt.db.doc('salesTransactions/sale').get()).data().netAmount, 1234);
});
test('N25 same-SKU aggregate shortage rejects the entire sale', async () => {
  const input = op({ lines: [tshirtLine(3), tshirtLine(3), accessoryLine()] }); await stage(input);
  await assert.rejects(call(input), { code: 'insufficient-event-hold' }); await unchanged();
});
test('N26 final count failure never commits earlier lines or clears UNKNOWN', async () => {
  const tc = createTshirtOperations(client().make());
  await assert.rejects(tc.count('count', 0, [{ sku, expectedQuantity: 8, quantity: 6 }, { sku: { ...sku, sizeId: 'm' }, expectedQuantity: 0, quantity: 0 }]));
  await unchanged(); assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 8); assert.ok(tc.pending());
});
test('N27 changed reconciliation generation blocks replay without releasing holds', async () => {
  await call(); await rt.db.doc('inventoryReservationAuthorities/tshirt').update({ reconciliationId: 'new-fixture-generation' });
  await assert.rejects(call(op(), { lookupOnly: true }), { code: 'operation-id-conflict' });
  assert.equal((await read('tshirt')).inventoryReservations.entries[0].quantity, 2);
});
test('N28 forged result cannot clear a pending client operation', async () => {
  const c = client(async o => ({ status: 'committed', operationId: o.operationId, replayed: false, revisions: { tshirt: 1, accessory: 1 }, intent: '0'.repeat(64) })).make();
  await assert.rejects(c.submit(op()), /result-mismatch/); assert.ok(c.pending()); await unchanged();
});
test('N29 stale receipt and duplicate receipt lines cannot add material', async () => {
  const line = { bodyId: 'b', colorId: 'c', sizeId: 's', quantity: 3 };
  await assert.rejects(call(op({ action: 'receipt', expected: { tshirt: 0 }, lines: [line, line] })), { code: 'duplicate-receipt-line' });
  await assert.rejects(call(op({ action: 'receipt', expected: { tshirt: 0 }, lines: [{ ...line, quantity: 2 }] })), { code: 'order-quantity-conflict' }); await unchanged();
});
test('N30 native silkscreen policy consumes blanks without consuming sheets', async () => {
  await rt.db.doc('products/tshirt').update({ 'productionMethods.d': 'silkscreen' });
  await call(op({ action: 'production', sourceId: 'task', expected: { tshirt: 0 }, lines: [] }));
  const d = await read('tshirt'); assert.equal(d.blank_stock.b.c.s.qty, 3); assert.equal(d.print_sheets.d.qty, 5); assert.equal(d.inventory_v2.b.d.c.s.qty, 10);
});
test('N31 unknown native production method fails closed without guessing sheet', async () => {
  await rt.db.doc('products/tshirt').delete();
  await assert.rejects(call(op({ action: 'production', sourceId: 'task', expected: { tshirt: 0 }, lines: [] })), { code: 'production-policy-required' }); await unchanged();
});
test('N32 cancellation cannot rebind original sale to a different session', async () => {
  await call(); await rt.db.doc('salesTransactions/sale').update({ sessionId: 'other' });
  await assert.rejects(call(op({ action: 'cancel', operationId: 'cancel', expected: { tshirt: 1, accessory: 1 }, lines: [] })), { code: 'original-sale-required' });
  assert.equal((await read('tshirt')).inventory_v2.b.d.c.s.qty, 6);
});
test('N33 storage failure prevents submission to shared writer', async () => {
  let calls = 0;
  const c = createOperationClient({ storage: { getItem: () => null, setItem: () => { throw new Error('disk-full'); } }, transport: () => { calls++; } });
  await assert.rejects(c.submit(op()), /disk-full/); assert.equal(calls, 0); await unchanged();
});
test('N34 live project and non-loopback host cannot enter adapter', async () => {
  await assert.rejects(executeOperation({ ...rt, db: { projectId: 'live-project' } }, token, op()), { code: 'wrong-project' });
  const saved = process.env.FIRESTORE_EMULATOR_HOST;
  try { process.env.FIRESTORE_EMULATOR_HOST = 'example.test:8087'; await assert.rejects(call(), /fixed loopback/); }
  finally { process.env.FIRESTORE_EMULATOR_HOST = saved; }
  await unchanged();
});
