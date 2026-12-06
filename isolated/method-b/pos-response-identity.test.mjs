import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPosWriterRuntime} from '../../js/services/posWriterRuntime.mjs';
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
for(const route of ['prepare','commit'])test(`identity changes while ${route} body decodes: no success or pending loss`,async()=>{
  const user={uid:'operator1',getIdToken:async()=> 'a.b.c'},other={uid:'operator2'};
  let current=user,changed=false,sequence=0;const storage=new Map(),calls=[];
  const runtime=createPosWriterRuntime({getUser:()=>current,locks:{request:async(k,o,f)=>f()},
    storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},newId:()=>`op${++sequence}`,
    request:async(path,options)=>{
      const body=JSON.parse(options.body);calls.push({path,body});
      return {ok:true,json:async()=>{
        if(!changed && path.endsWith('/'+route)){changed=true;await Promise.resolve();current=other;}
        if(path.endsWith('/prepare'))return {action:body.action,sourceId:body.transactionId,sessionId:body.sessionId,
          expected:{accessory:1},lines:[{stock:'accessory',sku:{designId:'d',quantityField:'piercing'},quantity:1,expectedQuantity:5}]};
        return {status:'committed',operationId:body.operationId,replayed:path.endsWith('/lookup'),intent:hash(body),revisions:{accessory:2},
          sale:{transactionId:body.sourceId,status:'completed',netSales:550,currency:'JPY'}};
      }};
    }});
  const input={transactionId:'sale1',sessionId:'session1'};
  await assert.rejects(runtime.commitQuickSale(input));
  if(route==='prepare') {assert.equal(calls.length,1);assert.equal(storage.size,0);}
  else {
    assert.equal(storage.size,1);const saved=JSON.parse(storage.get('pos-writer-v1:operator1'));
    current=user;assert.equal((await runtime.commitQuickSale(input)).transactionId,'sale1');
    assert.equal(calls.at(-1).path,'/api/pos/writer/lookup');assert.equal(calls.at(-1).body.operationId,saved.operationId);
    assert.equal(sequence,1);assert.equal(storage.size,0);
  }
});
