import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPosReceiptSaleReader} from './pos-receipt-sale-reader.mjs';
import {createPosWriterApi} from './pos-writer-api.mjs';
const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ?
  Object.fromEntries(Object.keys(x).sort().map(k => [k,canonical(x[k])])) : x;
const hash = x => createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function setup(action = 'pos') {
  const op = {version:1,operationId:'op1',sourceId:'sale1',action,expected:{accessory:1},
    lines:action === 'pos' ? [{stock:'accessory',sku:{designId:'d1',quantityField:'piercing'},expectedQuantity:2,quantity:1}] : []};
  const committed = {operationId:'op1',intent:hash(op),status:'committed',revisions:{accessory:2},movements:[]};
  const result = {...committed,replayed:false}, rows = new Map([
    ['inventoryWriteReceipts/op1',{schema:'operations-server-v1',actorUid:'fixture-operations-producer',
      operation:op,intent:hash(op),result:committed,resultHash:hash(committed),createdAt:'timestamp',businessProof:{sessionId:'session1'}}],
    ['salesTransactions/sale1',{status:action === 'pos' ? 'completed' : 'voided',sessionId:'session1',
      inventoryOperationId:action === 'pos' ? 'op1' : 'original',inventoryCancelOperationId:action === 'cancel' ? 'op1' : null,
      inventoryLines:op.lines,netSales:550,currency:'JPY',customerEmail:'never-return@example.test'}],
    [`transactionLocks/operations-${action}-sale1`,{operationId:'op1',intent:hash(op)}],
    ['salesSessions/session1',{status:'closed',inventoryLastOperationId:'later-op'}]
  ]);
  let reads = 0;
  const db = {projectId:'demo-icelolly-method-b',doc:path=>path,runTransaction:async(fn,options)=>{
    assert.deepEqual(options,{readOnly:true});reads++;
    const snapshot = structuredClone(rows), get = async path => ({exists:snapshot.has(path),data:()=>snapshot.get(path)});
    // No create/update/set/delete methods: this connection has no write surface.
    return fn({get,getAll:async(...paths)=>Promise.all(paths.map(get))});
  }};
  const reader = createPosReceiptSaleReader({db,projectId:db.projectId,actorUid:'fixture-operations-producer',hash,isTimestamp:v=>v==='timestamp'});
  const api = createPosWriterApi({auth:{verifyIdToken:async()=>({uid:'operator1',email_verified:true})},
    authorize:async p=>p.uid==='operator1',prepare:async()=>{throw Error('unused');},write:async()=>result,readSale:reader});
  const call = () => api({method:'POST',path:'/api/pos/writer/lookup',authorization:'Bearer a.b.c',contentType:'application/json',body:JSON.stringify(op)});
  return {op,result,rows,reader,call,reads:()=>reads};
}
test('sale and cancellation read the native result through the authenticated API, with no private fields',async()=>{
  for (const action of ['pos','cancel']) {
    const f=setup(action), response=await f.call();
    assert.equal(response.status,200);
    assert.deepEqual(response.body.sale,{transactionId:'sale1',status:action==='pos'?'completed':'voided',netSales:550,currency:'JPY'});
    assert.equal(f.reads(),1);
  }
});
test('lost ACK replay accepts the original receipt even after later session activity',async()=>{
  const f=setup();f.result.replayed=true;
  assert.equal((await f.call()).status,200);
  assert.equal(f.rows.get('salesSessions/session1').inventoryLastOperationId,'later-op');
});
test('wrong operation, lock, session, missing sale, or later cancellation cannot return success',async()=>{
  for (const change of [
    f=>{f.rows.get('salesTransactions/sale1').inventoryOperationId='another';},
    f=>{f.rows.get('transactionLocks/operations-pos-sale1').intent='other';},
    f=>{f.rows.get('salesTransactions/sale1').sessionId='another';},
    f=>{f.rows.delete('salesTransactions/sale1');},
    f=>{f.rows.delete('salesSessions/session1');},
    f=>{f.rows.get('salesTransactions/sale1').status='voided';},
    f=>{f.rows.get('salesTransactions/sale1').inventoryLines=[];},
    f=>{f.rows.get('salesTransactions/sale1').netSales=NaN;}
  ]) {const f=setup();change(f);assert.equal((await f.call()).status,409);}
});
test('forged or mismatched writer response and durable receipt are rejected',async()=>{
  for (const change of [
    f=>{f.result.intent='wrong';},
    f=>{f.result.revisions={accessory:99};},
    f=>{f.rows.get('inventoryWriteReceipts/op1').actorUid='other';},
    f=>{f.rows.get('inventoryWriteReceipts/op1').resultHash='wrong';},
    f=>{f.rows.get('inventoryWriteReceipts/op1').operation={...f.op,sourceId:'another'};},
    f=>{f.rows.get('inventoryWriteReceipts/op1').createdAt=null;}
  ]) {const f=setup();change(f);assert.equal((await f.call()).status,409);}
});
test('invalid caller and path IDs fail before any database read',async()=>{
  const f=setup();
  await assert.rejects(f.reader({uid:'operator1'},{...f.op,sourceId:'../other'},f.result));
  await assert.rejects(f.reader(null,f.op,f.result));
  assert.equal(f.reads(),0);
});
