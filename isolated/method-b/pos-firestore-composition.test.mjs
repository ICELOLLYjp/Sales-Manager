import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPosWriterFirestoreApi} from './pos-writer-api.mjs';
import {createPosWriterRuntime} from '../../js/services/posWriterRuntime.mjs';

const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function fixture() {
  const rows=new Map(),storage=new Map(),calls=[];
  const flags={lost:false,corrupt:false,deny:false,revokeDuringRead:false};
  let commits=0,lookups=0,reads=0,ids=0;
  const get=async path=>({exists:rows.has(path),data:()=>structuredClone(rows.get(path))});
  const db={projectId:'demo-icelolly-method-b',doc:path=>path,runTransaction:async(fn,options)=>{
    assert.deepEqual(options,{readOnly:true});reads++;
    if(flags.revokeDuringRead)flags.deny=true;
    return fn({get,getAll:async(...paths)=>Promise.all(paths.map(get))});
  }};
  const api=createPosWriterFirestoreApi({
    auth:{verifyIdToken:async(token,revoked)=>{assert.equal(token,'a.b.c');assert.equal(revoked,true);return {uid:'operator1',email_verified:true};}},
    authorize:async()=>!flags.deny,
    prepare:async(_,p)=>({action:p.action,sourceId:p.transactionId,sessionId:'session1',expected:{accessory:1},
      lines:p.action==='pos'?[{stock:'accessory',sku:{designId:'d1',quantityField:'piercing'},expectedQuantity:2,quantity:1}]:[]}),
    authorizeWriter:async(principal,op,opts)=>{
      assert.equal(principal.uid,'operator1');assert.equal(op.sourceId,'sale1');assert.equal(typeof opts.lookupOnly,'boolean');
      if(flags.deny)throw Error('denied');return 'private-writer-token';
    },
    execute:async(token,op,{lookupOnly})=>{
      assert.equal(token,'private-writer-token');
      if(lookupOnly) {lookups++;return {...rows.get('inventoryWriteReceipts/'+op.operationId).result,replayed:true};}
      commits++;
      const result={status:'committed',operationId:op.operationId,intent:hash(op),revisions:{accessory:2},movements:[]};
      rows.set('inventoryWriteReceipts/'+op.operationId,{schema:'operations-server-v1',actorUid:'fixture-operations-producer',
        operation:op,intent:hash(op),result,resultHash:hash(result),createdAt:'timestamp',businessProof:{sessionId:'session1'}});
      rows.set('salesTransactions/sale1',{status:op.action==='pos'?'completed':'voided',sessionId:'session1',
        inventoryOperationId:op.operationId,inventoryCancelOperationId:op.operationId,inventoryLines:op.lines,
        netSales:550,currency:'JPY',customerEmail:'must-not-escape@example.test'});
      rows.set('transactionLocks/operations-'+op.action+'-sale1',{operationId:flags.corrupt?'other':op.operationId,intent:hash(op)});
      rows.set('salesSessions/session1',{status:'closed'});
      return {...result,replayed:false};
    },
    readback:{db,projectId:db.projectId,actorUid:'fixture-operations-producer',hash,isTimestamp:x=>x==='timestamp'}
  });
  const user={uid:'operator1',getIdToken:async()=> 'a.b.c'};
  const runtime=createPosWriterRuntime({getUser:()=>user,newId:()=>`op${++ids}`,locks:{request:async(k,o,fn)=>fn()},
    storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    request:async(path,args)=>{
      calls.push(path);
      const result=await api({method:args.method,path,authorization:args.headers.Authorization,
        contentType:args.headers['Content-Type'],body:args.body});
      if(flags.lost&&path.endsWith('/commit')){flags.lost=false;throw Error('ACK lost');}
      return {ok:result.status===200,json:async()=>result.body};
    }});
  return {flags,rows,storage,runtime,counts:()=>({commits,lookups,reads,ids}),calls};
}
const sale={transactionId:'sale1',sessionId:'session1'};
test('native POS -> authenticated endpoint -> concrete Firestore receipt reader; sale and cancellation',async()=>{
  const f=fixture();
  assert.deepEqual(await f.runtime.commitQuickSale(sale),{transactionId:'sale1',status:'completed',netSales:550,currency:'JPY'});
  assert.deepEqual(await f.runtime.voidSaleTransaction(sale),{transactionId:'sale1',status:'voided',netSales:550,currency:'JPY'});
  assert.equal(f.storage.size,0);assert.equal(f.counts().reads,2);
});
test('lost commit ACK recovers by the original operation lookup without another commit',async()=>{
  const f=fixture();f.flags.lost=true;
  await assert.rejects(f.runtime.commitQuickSale(sale));assert.equal(f.storage.size,1);
  assert.equal((await f.runtime.commitQuickSale(sale)).transactionId,'sale1');
  assert.deepEqual(f.counts(),{commits:1,lookups:1,reads:2,ids:1});assert.equal(f.storage.size,0);
});
test('mismatched Firestore lock blocks success and retains pending until same-ID reconciliation',async()=>{
  const f=fixture();f.flags.corrupt=true;
  await assert.rejects(f.runtime.commitQuickSale(sale));assert.equal(f.storage.size,1);
  await assert.rejects(f.runtime.commitQuickSale(sale));assert.equal(f.counts().commits,1);assert.equal(f.counts().ids,1);
  f.rows.get('transactionLocks/operations-pos-sale1').operationId='op1';
  assert.equal((await f.runtime.commitQuickSale(sale)).status,'completed');assert.equal(f.storage.size,0);
});
test('authorization loss during readback cannot clear pending or report a committed sale',async()=>{
  const f=fixture();f.flags.revokeDuringRead=true;
  await assert.rejects(f.runtime.commitQuickSale(sale));assert.equal(f.storage.size,1);
  await assert.rejects(f.runtime.commitQuickSale(sale));assert.equal(f.counts().lookups,0);
  f.flags.revokeDuringRead=false;f.flags.deny=false;
  assert.equal((await f.runtime.commitQuickSale(sale)).status,'completed');
  assert.equal(f.counts().commits,1);assert.equal(f.counts().lookups,1);
});
