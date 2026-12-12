// Isolated server adapters. Never imported by a deployed application.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { ApiError, normalize, hash, revision, target, updatedField, reservationFloor, assertReservationAuthority } from './inventory.mjs';
import { assertIsolated, PROJECT } from './runtime.mjs';
import { commitmentId } from './reservations.mjs';
import {verifyPosCommit,commercialSale} from './pos-commercial-reader.mjs';
import {nativePosSessionPatch} from './pos-native-business.mjs';
import { createPosWriterEndpoint } from './pos-writer-endpoint.mjs';
import { createPosWriterApi } from './pos-writer-api.mjs';
import { createPosReceiptSaleReader } from './pos-receipt-sale-reader.mjs';

export function bindPosWriterEndpoint(rt, authorize) {
  return createPosWriterEndpoint({
    authorize,
    execute: (token, operation, options) => executeOperation(rt, token, operation, options)
  });
}

export function bindPosWriterApi(rt, { authorize, prepare, issueWriterToken, readSale }) {
  assertIsolated();
  const write = bindPosWriterEndpoint(rt, issueWriterToken);
  const reader = readSale ?? createPosReceiptSaleReader({db:rt.db, projectId:PROJECT,
    actorUid:OPERATIONS_ACTOR, hash, isTimestamp:value => value instanceof Timestamp});
  return createPosWriterApi({ auth: rt.auth, authorize, prepare, write, readSale:reader });
}

export const OPERATIONS_ACTOR = 'fixture-operations-producer';
const fail = code => { throw new ApiError(409, code); };
const object = x => x && Object.getPrototypeOf(x) === Object.prototype;
const exact = (x, keys) => object(x) && Object.keys(x).sort().join() === [...keys].sort().join();
const ident = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x) && !['__proto__', 'prototype', 'constructor'].includes(x);
const count = x => Number.isSafeInteger(x) && x >= 0 && !Object.is(x, -0);
const paths = { tshirt: 'tshirtStock/master', accessory: 'accessoryStock/shared' };
const fields = ['version', 'operationId', 'action', 'sourceId', 'expected', 'lines'];

// Trusted composition only. Keeps assertIsolated and the existing all-line
// writer unchanged; this does not turn a demo writer into a deployed service.
export function createCommercialPosOperation(rt,{reader,authorize,readWriterPolicy}) {
  if(![reader,authorize,readWriterPolicy].every(f=>typeof f==='function'))throw Error('pos-commercial-unconfigured');
  const runtime={...rt,posCommercial:reader,authorizePos:async(principal,op,tx)=>{
    const p=await readWriterPolicy(tx);
    return p?.commonWriterOnly===true&&p.legacyWriterDisabled===true&&p.restoreCurrent===true&&
      await authorize(principal,op,tx)===true;
  }};
  return (token,input,options)=>executeOperation(runtime,token,input,options);
}

function request(input) {
  if (!exact(input, fields) || input.version !== 1 || !ident(input.operationId) || !ident(input.sourceId)
    || !['pos', 'cancel', 'manual', 'count', 'production', 'receipt'].includes(input.action)
    || !object(input.expected) || !Object.keys(input.expected).length
    || Object.entries(input.expected).some(([s, r]) => !Object.hasOwn(paths, s) || !count(r) || r === Number.MAX_SAFE_INTEGER)
    || !Array.isArray(input.lines) || input.lines.length > 50) fail('invalid-operation');
  if (['production', 'cancel'].includes(input.action) ? input.lines.length !== 0 : input.lines.length === 0) fail('invalid-lines');
  const lines = input.lines.map(l => {
    if (input.action === 'receipt') {
      if (!exact(l, ['bodyId', 'colorId', 'sizeId', 'quantity']) || ![l.bodyId, l.colorId, l.sizeId].every(ident) || !count(l.quantity) || !l.quantity) fail('invalid-receipt-line');
      return { ...l };
    }
    if (!exact(l, ['stock', 'sku', 'expectedQuantity', 'quantity']) || !Object.hasOwn(input.expected, l.stock)
      || !count(l.quantity) || !count(l.expectedQuantity) || (input.action === 'pos' && l.quantity === 0)) fail('invalid-line');
    const n = normalize({ version: 1, operationId: input.operationId, ...l, expectedRevision: input.expected[l.stock] });
    return { stock: n.stock, sku: n.sku, expectedQuantity: n.expectedQuantity, quantity: n.quantity };
  });
  if (['production', 'receipt'].includes(input.action) && Object.keys(input.expected).join() !== 'tshirt') fail('invalid-stock-scope');
  return { ...input, expected: { ...input.expected }, lines };
}

function aggregate(op) {
  const grouped = new Map();
  for (const line of op.lines) {
    const key = hash({ stock: line.stock, sku: line.sku }), previous = grouped.get(key);
    if (previous) {
      if (op.action !== 'pos' || previous.expectedQuantity !== line.expectedQuantity) fail('duplicate-or-conflicting-sku');
      previous.quantity += line.quantity;
      if (!count(previous.quantity)) fail('quantity-overflow');
    } else grouped.set(key, { ...line });
  }
  return [...grouped.values()];
}

function quantityCell(root, keys) {
  let cell = root;
  for (const key of keys) {
    if (!object(cell) || !Object.hasOwn(cell, key)) fail('unknown-material');
    cell = cell[key];
  }
  if (!object(cell) || !count(cell.qty)) fail('unknown-material');
  return cell;
}

// Extends the existing writer primitives and co-located authority/ledger/receipt
// contract. All reads precede all writes, including native business records.
export async function executeOperation(rt, token, input, { lookupOnly = false, principal } = {}) {
  assertIsolated();
  if (rt.db.projectId !== PROJECT) fail('wrong-project');
  return executeCore(rt,token,input,{lookupOnly,principal},OPERATIONS_ACTOR,'isolated_pending');
}

// Explicit existing-runtime composition. No SDK initialization, deployment,
// automatic cutover, fixture identity or environment-based production fallback.
export function createExistingPosOperation(rt,{projectId,actorUid,pendingStatus,reader,authorize,readWriterPolicy}) {
  if(!ident(projectId)||projectId.startsWith('demo-')||rt.db.projectId!==projectId||!ident(actorUid)||actorUid.startsWith('fixture-')||
    !ident(pendingStatus)||['isolated_pending','completed','voided','cancelled'].includes(pendingStatus)||
    ![reader,authorize,readWriterPolicy].every(f=>typeof f==='function'))fail('runtime-unconfigured');
  const runtime={...rt,posCommercial:reader,nativeSummary:true,authorizePos:async(principal,op,tx)=>{
    const p=await readWriterPolicy(tx);
    return p?.projectId===projectId&&p.commonWriterOnly===true&&p.legacyWriterDisabled===true&&p.restoreCurrent===true&&
      await authorize(principal,op,tx)===true;
  }};
  return (token,input,options)=>{
    if(!['pos','cancel'].includes(input?.action))fail('runtime-action-denied');
    return executeCore(runtime,token,input,options,actorUid,pendingStatus);
  };
}

async function executeCore(rt,token,input,{lookupOnly=false,principal}={},actorUid,pendingStatus) {
  let claims;
  try { claims = await rt.auth.verifyIdToken(token, true); } catch { throw new ApiError(401, 'unauthenticated'); }
  if (claims.uid !== actorUid || claims.inventoryProducer !== 'operations' || claims.email_verified !== true) throw new ApiError(403, 'forbidden');
  const op = request(input), intent = hash(op), db = rt.db;
  const stocks = Object.keys(op.expected).sort();
  const receipt = db.doc(`inventoryWriteReceipts/${op.operationId}`);
  return db.runTransaction(async tx => {
    const snapshots = await tx.getAll(receipt, ...stocks.flatMap(s => [db.doc(paths[s]), db.doc(`inventoryReservationAuthorities/${s}`)]));
    const done = snapshots[0], states = {}, authority = {};
    for (let i = 0; i < stocks.length; i++) {
      const s = stocks[i], snap = snapshots[1 + i * 2], a = snapshots[2 + i * 2];
      if (!snap.exists) fail('stock-not-found');
      const data = snap.data();
      assertReservationAuthority(a, data.inventoryReservations, paths[s]);
      reservationFloor(data.inventoryReservations, { version: 1, operationId: op.operationId, stock: s, sku: s === 'tshirt' ? { bodyId: 'validation', designId: 'validation', colorId: 'validation', sizeId: 'validation' } : { designId: 'validation', quantityField: 'piercing' }, expectedRevision: op.expected[s], expectedQuantity: 0, quantity: 0 });
      states[s] = data; authority[s] = a.data();
    }
    if (done.exists) {
      const r = done.data();
      if (r.schema !== 'operations-server-v1' || r.actorUid !== claims.uid || r.intent !== intent || hash(r.operation) !== intent
        || !(r.createdAt instanceof Timestamp) || !r.result || r.resultHash !== hash(r.result)
        || r.result.operationId !== op.operationId || r.result.intent !== intent
        || stocks.some(s => revision(states[s]) < op.expected[s] + 1 || r.result.revisions[s] !== op.expected[s] + 1
          || r.reconciliationIds[s] !== authority[s].reconciliationId)) fail('operation-id-conflict');
      if(rt.posCommercial && ['pos','cancel'].includes(op.action)) {
        const sale=await tx.get(db.doc(`salesTransactions/${op.sourceId}`));
        if(!sale.exists || !ident(principal?.uid) || r.businessProof?.schema!=='pos-commercial-v1' ||
          r.businessProof.commercialHash!==hash(commercialSale(sale.data())) ||
          await rt.authorizePos(principal,op,tx)!==true) fail('commercial-replay-denied');
      }
      return { ...r.result, replayed: true };
    }
    if (lookupOnly) return { status: 'unknown', operationId: op.operationId };
    for (const s of stocks) if (revision(states[s]) !== op.expected[s]) fail('inventory-conflict');
    const changes = {}, effects = [], movements = [];
    let businessProof = null;
    const current = s => ({ ...states[s], ...changes[s] });
    const patch = (s, value) => { changes[s] = { ...changes[s], ...value }; };
    const adjust = (line, quantity) => {
      const data = current(line.stock), n = { ...line, quantity, operationId: op.operationId, expectedRevision: op.expected[line.stock], version: 1 };
      const { cell, field } = target(data, n);
      if (cell[field] !== line.expectedQuantity) fail('inventory-conflict');
      if (!count(quantity)) fail('insufficient-stock');
      if (quantity < reservationFloor(data.inventoryReservations, n).total) fail('reserved-stock-floor');
      patch(line.stock, updatedField(data, { ...n, quantity }));
      movements.push({ stock: line.stock, sku: line.sku, before: line.expectedQuantity, after: quantity });
    };
    if (op.action === 'pos' || op.action === 'cancel') {
      const saleRef = db.doc(`salesTransactions/${op.sourceId}`);
      const lockRef = db.doc(`transactionLocks/operations-${op.action}-${op.sourceId}`);
      const [sale, lock] = await tx.getAll(saleRef, lockRef);
      if (lock.exists) fail('source-already-committed');
      let lines, sessionId, originalProof;
      if (op.action === 'pos') {
        if (!sale.exists || sale.data().status !== pendingStatus || sale.data().inventoryOperationId) fail('pending-sale-required');
        const row = sale.data();
        // Server-staged complete sale, preserving prices, discounts and other
        // native fields. Client omission/reordering never selects a subset.
        if (hash(row.inventoryLines) !== hash(op.lines) || !ident(row.sessionId)) fail('complete-sale-required');
        sessionId = row.sessionId; lines = aggregate(op);
      } else {
        if (!sale.exists || sale.data().status !== 'completed' || !ident(sale.data().inventoryOperationId)) fail('original-sale-required');
        const row = sale.data(), original = await tx.get(db.doc(`inventoryWriteReceipts/${row.inventoryOperationId}`));
        if (!original.exists) fail('original-sale-required');
        const r = original.data();
        if (r.schema !== 'operations-server-v1' || r.actorUid !== actorUid || r.operation?.action !== 'pos'
          || r.operation.sourceId !== op.sourceId || r.intent !== hash(r.operation) || r.resultHash !== hash(r.result)
          || !(r.createdAt instanceof Timestamp) || hash(row.inventoryLines) !== hash(r.operation.lines)
          || r.operation.operationId !== row.inventoryOperationId || r.result?.operationId !== row.inventoryOperationId
          || r.result.intent !== r.intent || r.businessProof?.sessionId !== row.sessionId
          || hash(Object.keys(r.operation.expected).sort()) !== hash(stocks)
          || stocks.some(s => revision(states[s]) < r.operation.expected[s] + 1 || r.result.revisions[s] !== r.operation.expected[s] + 1
            || r.reconciliationIds[s] !== authority[s].reconciliationId)) fail('original-sale-required');
        originalProof=r.businessProof;
        sessionId = row.sessionId; lines = aggregate(r.operation).map(l => {
          const { cell, field } = target(current(l.stock), l);
          return { ...l, expectedQuantity: cell[field] };
        });
      }
      const sessionRef = db.doc(`salesSessions/${sessionId}`), session = await tx.get(sessionRef);
      if (!session.exists || session.data().status !== 'open') fail('open-session-required');
      businessProof = { sessionId };
      if(rt.posCommercial) {
        if(!ident(principal?.uid)||typeof rt.authorizePos!=='function'||await rt.authorizePos(principal,op,tx)!==true) fail('commercial-access-denied');
        businessProof=await verifyPosCommit({reader:rt.posCommercial,hash,tx,principal,op,sale:sale.data(),originalProof});
      }
      for (const line of lines) {
        const data = current(line.stock), ledger = structuredClone(data.inventoryReservations);
        reservationFloor(ledger, { ...line, version: 1, operationId: op.operationId, expectedRevision: op.expected[line.stock] });
        const id = commitmentId({ kind: 'event', source: { namespace: 'session', documentId: sessionId, lineId: hash({ stock: line.stock, sku: line.sku }) }, ...line });
        const hold = ledger.entries.find(e => e.id === id);
        if (!hold || hold.kind !== 'event' || hold.state !== 'confirmed' || hash(hold.sku) !== hash(line.sku)) fail('confirmed-event-hold-required');
        const delta = op.action === 'pos' ? -line.quantity : line.quantity;
        if (!count(hold.quantity + delta)) fail('insufficient-event-hold');
        hold.quantity += delta; patch(line.stock, { inventoryReservations: ledger });
        adjust(line, line.expectedQuantity + delta);
      }
      effects.push(['update', saleRef, { status: op.action === 'pos' ? 'completed' : 'voided', [op.action === 'pos' ? 'inventoryOperationId' : 'inventoryCancelOperationId']: op.operationId }]);
      effects.push(['create', lockRef, { operationId: op.operationId, intent }]);
      // No duplicate sales counter. Keep the existing session intact and stamp
      // the operation for reconciliation; native UI totals remain derived.
      effects.push(['update', sessionRef, { inventoryLastOperationId: op.operationId,
        ...(rt.nativeSummary?nativePosSessionPatch(session.data(),sale.data(),op.action):{}) }]);
    } else if (op.action === 'manual' || op.action === 'count') {
      for (const line of aggregate(op)) adjust(line, line.quantity);
    } else if (op.action === 'production') {
      const data = current('tshirt'), task = data.production_tasks?.[op.sourceId];
      if (!task || task.id !== op.sourceId || !count(task.qty) || !task.qty || !['stock', 'order'].includes(task.purpose)
        || !['inhouse', 'outsourced'].includes(task.method) || ![task.bodyId, task.designId, task.colorId, task.sizeId].every(ident)) fail('known-production-task-required');
      reservationFloor(data.inventoryReservations, { version: 1, operationId: op.operationId, stock: 'tshirt', sku: Object.fromEntries(['bodyId', 'designId', 'colorId', 'sizeId'].map(k => [k, task[k]])), expectedRevision: op.expected.tshirt, expectedQuantity: 0, quantity: 0 });
      if (task.method === 'inhouse') {
        const product = await tx.get(db.doc('products/tshirt'));
        const method = product.exists ? product.data().productionMethods?.[task.designId] : null;
        const subEnabled = data.sheet_settings?.[task.designId]?.subEnabled;
        if (!['sheet', 'silkscreen'].includes(method) || (method === 'sheet' && typeof subEnabled !== 'boolean')) fail('production-policy-required');
        const blank = structuredClone(data.blank_stock), cell = quantityCell(blank, [task.bodyId, task.colorId, task.sizeId]);
        if (cell.qty < task.qty) fail('insufficient-material');
        cell.qty -= task.qty; patch('tshirt', { blank_stock: blank });
        // Read the existing product method and sheet_settings in this same
        // transaction. Missing settings are UNKNOWN, never an inferred method.
        if (method === 'sheet') {
          const sheets = structuredClone(data.print_sheets), sheet = sheets?.[task.designId];
          for (const field of subEnabled ? ['qty', 'subQty'] : ['qty']) {
            if (!sheet || !count(sheet[field])) fail('unknown-material');
            if (sheet[field] < task.qty) fail('insufficient-material');
            sheet[field] -= task.qty;
          }
          patch('tshirt', { print_sheets: sheets });
        }
      }
      if (task.purpose === 'stock') {
        const line = { stock: 'tshirt', sku: Object.fromEntries(['bodyId', 'designId', 'colorId', 'sizeId'].map(k => [k, task[k]])) };
        const { cell, field } = target(data, line);
        adjust({ ...line, expectedQuantity: cell[field] }, cell[field] + task.qty);
      }
      const tasks = { ...data.production_tasks }; delete tasks[op.sourceId];
      patch('tshirt', { production_tasks: tasks });
    } else {
      const data = current('tshirt'), blank = structuredClone(data.blank_stock), orders = structuredClone(data.blank_orders), seen = new Set();
      for (const l of op.lines) {
        const keys = [l.bodyId, l.colorId, l.sizeId], key = hash(keys);
        if (seen.has(key)) fail('duplicate-receipt-line'); seen.add(key);
        const stock = quantityCell(blank, keys), order = quantityCell(orders, keys);
        if (order.qty !== l.quantity) fail('order-quantity-conflict');
        if (!count(stock.qty + l.quantity)) fail('quantity-overflow');
        stock.qty += l.quantity; order.qty = 0;
      }
      patch('tshirt', { blank_stock: blank, blank_orders: orders });
    }
    // Every declared stock participates in the atomic operation, including an
    // order-production task that correctly adds no finished goods.
    if (stocks.some(s => !changes[s])) fail('unused-stock-scope');
    const result = { operationId: op.operationId, intent, status: 'committed', revisions: Object.fromEntries(stocks.map(s => [s, op.expected[s] + 1])), movements };
    if(rt.posCommercial&&['pos','cancel'].includes(op.action)&&await rt.authorizePos(principal,op,tx)!==true)fail('commercial-access-denied');
    for (const s of stocks) {
      const ledger = current(s).inventoryReservations;
      tx.update(db.doc(paths[s]), { ...changes[s], inventoryRevision: op.expected[s] + 1, inventoryWriteProtocol: 1, updatedAt: FieldValue.serverTimestamp() });
      tx.update(db.doc(`inventoryReservationAuthorities/${s}`), { ledgerHash: hash(ledger), updatedAt: FieldValue.serverTimestamp() });
    }
    for (const [method, ref, value] of effects) tx[method](ref, { ...value, updatedAt: FieldValue.serverTimestamp() });
    tx.create(db.doc(`inventoryMovements/operations-${op.operationId}`), { action: op.action, sourceId: op.sourceId, movements, createdAt: FieldValue.serverTimestamp() });
    tx.create(receipt, { schema: 'operations-server-v1', actorUid: claims.uid, intent, operation: op, result, resultHash: hash(result), businessProof, reconciliationIds: Object.fromEntries(stocks.map(s => [s, authority[s].reconciliationId])), createdAt: FieldValue.serverTimestamp() });
    return { ...result, replayed: false };
  }, { maxAttempts: 5 });
}
