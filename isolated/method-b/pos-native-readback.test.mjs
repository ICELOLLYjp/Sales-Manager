import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {commercialSale} from './pos-commercial-reader.mjs';
import {createPosReceiptSaleReader} from './pos-receipt-sale-reader.mjs';
const sort=v=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(sort(v))).digest('hex');
for(const method of ['cash','external_terminal','stripe'])for(const action of ['pos','cancel']){
 test(method+' '+action+' binds receipt to original payment',async()=>{
  const op={action,sourceId:'t1',operationId:'op1',lines:[]},intent=hash(op);
  const sale={paymentMethod:method,sessionId:'s1',netSales:6380,currency:'JPY',inventoryLines:[],
   inventoryOperationId:'op1',inventoryCancelOperationId:'op1',status:action==='pos'?'completed':'voided'};
  const common={sourceId:'t1',sessionId:'s1',netSales:6380,currency:'JPY',commercialHash:hash(commercialSale(sale))};
  const proof={...common,uid:'original',method};
  if(method==='stripe')Object.assign(sale,{providerPaymentIntentId:'pi_Test',providerPaymentStatus:'paid'});
  else sale.posReceived={...proof,receivedAt:10};
  const paymentEvidenceHash=hash({...common,verified:true,evidenceId:method==='stripe'?'pi_Test':hash(proof)});
  const result={status:'committed',operationId:'op1',intent};
  const receipt={schema:'operations-server-v1',actorUid:'writer',intent,operation:op,result,resultHash:hash(result),createdAt:10,
    businessProof:{schema:'pos-commercial-v1',sessionId:'s1',commercialHash:common.commercialHash,paymentEvidenceHash}};
  const wrap=data=>({exists:true,data:()=>data});
  const tx={getAll:async()=>[receipt,sale,{operationId:'op1',intent}].map(wrap),get:async()=>wrap({})};
  const read=createPosReceiptSaleReader({db:{projectId:'test',doc:k=>k,runTransaction:fn=>fn(tx)},projectId:'test',
   hash,actorUid:'writer',isTimestamp:x=>x===10,requireCommercialProof:true,requireNativePayment:true});
  const run=()=>read({uid:'staff'},op,{...result,replayed:true});
  assert.equal((await run()).transactionId,'t1');
  if(method==='stripe')sale.providerPaymentIntentId='pi_Other';else sale.posReceived.uid='other';
  await assert.rejects(run(),/pos-sale-receipt-unavailable/);
 });
}
