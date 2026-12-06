import test from 'node:test';
import assert from 'node:assert/strict';
import { createLockedPosClient } from './locked-pos-client.mjs';

function setup(transport) {
  const data = new Map(), queues = new Map(); let ids = 0;
  const storage = { getItem: k => data.get(k), setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) };
  const locks = { request(name, options, action) {
    assert.equal(options.mode, 'exclusive');
    const next = (queues.get(name) || Promise.resolve()).then(action);
    queues.set(name, next.catch(() => {})); return next;
  } };
  return { make: () => createLockedPosClient({locks, storage, transport, key:'shared-sale', newId:()=>`op-${++ids}`}), ids:()=>ids };
}

test('two tabs serialize sale and cancellation; UNKNOWN keeps original ID and performs lookup only', async () => {
  let release, started; const ready = new Promise(r=>{started=r;}); const calls=[];
  const f=setup(async(op,options)=>{ calls.push({op,options});
    if(calls.length===1) { started(); await new Promise(r=>{release=r;}); }
    return {status:'unknown',operationId:op.operationId};
  });
  const a=f.make(), b=f.make();
  const first=a.commitQuickSale('sale',{stock:2},[{quantity:1}]); await ready;
  const second=b.voidSaleTransaction('sale',{stock:3});
  await Promise.resolve(); assert.equal(calls.length,1); release();
  await Promise.all([first,second]); assert.equal(f.ids(),1);
  assert.deepEqual(calls[1],{op:calls[0].op,options:{lookupOnly:true}});
  assert.deepEqual(a.pending(),b.pending());
});

test('lost response releases browser lock but next tab retains and looks up persisted operation', async () => {
  const calls=[]; const f=setup(async(op,options)=>{
    calls.push({op,options}); if(calls.length===1) throw Error('lost-response');
    return {status:'unknown',operationId:op.operationId};
  });
  await assert.rejects(f.make().commitQuickSale('sale',{stock:0},[]),/lost-response/);
  await f.make().voidSaleTransaction('different-sale',{stock:1});
  assert.equal(f.ids(),1); assert.deepEqual(calls[1],{op:calls[0].op,options:{lookupOnly:true}});
});

test('missing shared lock or storage key fails closed before any transport call', () => {
  let calls=0; const transport=()=>{calls++;};
  assert.throws(()=>createLockedPosClient({transport,key:'shared'}),/shared-pos-lock-required/);
  assert.throws(()=>createLockedPosClient({transport,locks:{request(){}},key:''}),/shared-pos-lock-required/);
  assert.equal(calls,0);
});

test('queued submission freezes input before caller mutation', async () => {
  let captured;
  const f=setup(async op=>{captured=op; return {status:'unknown',operationId:op.operationId};});
  const lines=[{quantity:1}], expected={stock:0};
  const promise=f.make().commitQuickSale('sale',expected,lines);
  lines[0].quantity=999; expected.stock=999;
  await promise; assert.equal(captured.lines[0].quantity,1); assert.equal(captured.expected.stock,0);
});
