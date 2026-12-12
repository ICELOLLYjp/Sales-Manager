import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createNativeStage} from './pos-native-stage.mjs';
import {createReceivedPayment} from './pos-received.mjs';
import {createPosCommercialReader,createPosPricingReader} from './pos-commercial-reader.mjs';
import {createPosDiscountVerifier,nativePosSessionPatch} from './pos-native-business.mjs';
import {createPosWriterApi} from './pos-writer-api.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function setup(method='cash'){
 const rows=new Map([['salesSessions/s',{currency:'JPY',status:'open'}],['products/pierce',{prices:{JPY:1000}}],
 ['accessoryStock/shared',{designs:[{id:'d',piercing:3}]}]]);
 const tx={get:async p=>({exists:rows.has(p),data:()=>rows.get(p)}),getAll:async(...ps)=>Promise.all(ps.map(tx.get)),
 create:(p,v)=>{assert(!rows.has(p));rows.set(p,v);}};
 const db={doc:p=>p,runTransaction:f=>f(tx)},principal={uid:'staff'},pendingStatus='pending';
 const state={commonWriterOnly:true,legacyWriterDisabled:true,restoreCurrent:true,projectId:'existing'};
 const staff=async p=>p.uid==='staff',config={db,hash,authorizeSession:staff,verifyDiscounts:createPosDiscountVerifier({authorizeStaff:staff})};
 const inventory={revision:()=>1,normalize:x=>x,assertReservationAuthority:()=>{},target:d=>({cell:d.designs[0],field:'piercing'})};
 const stage=createNativeStage({db,inventory,hash,pendingStatus,pricing:createPosPricingReader(config)});
 const pay=createReceivedPayment({db,hash,stage,staff,pendingStatus,policy:()=>state,serverTimestamp:()=>1,projectId:'existing',
 stripeReader:async()=>({verified:true,evidenceId:'pi_test'})});
 const api=createPosWriterApi({auth:{verifyIdToken:async(t,revoked)=>{assert(revoked);return {uid:'staff',email_verified:true};}},
 authorize:staff,prepare:async()=>({ok:true}),write:()=>{},readSale:()=>{},confirmReceipt:pay.confirm});
 const req={action:'pos',sessionId:'s',transactionId:'t',receiptReview:true,native:{transactionId:'t',sessionId:'s',paymentMethod:method,
 orderDiscount:50,items:[{lineId:'l',category:'pierce',variantId:'accessory__pierce__d',inventoryKey:'accessory:d|piercing',
 unitPrice:1000,quantity:1,setDiscount:100,manualDiscount:50}]}};
 const post=received=>api({method:'POST',path:'/api/pos/writer/prepare',authorization:'Bearer a.b.c',contentType:'application/json',body:JSON.stringify({...req,received})});
 const read=createPosCommercialReader({...config,readPaymentEvidence:pay.read});
 const sale=()=>rows.get('salesTransactions/t');
 const proof=(originalProof=null)=>read({principal,tx,sale:sale(),action:originalProof?'cancel':'pos',sourceId:'t',originalProof});
 return {rows,state,req,post,proof,sale,principal};
}
for(const m of ['cash','external_terminal','manual'])test(m+' authenticated review, idempotent receipt, commit proof, cancellation',async()=>{
 const f=setup(m),r=await f.post();assert.equal(r.body.netSales,800);assert(!f.sale());
 assert.equal((await f.post(r.body.binding)).body.status,'received');const sale=f.sale();
 assert.equal((await f.post(r.body.binding)).status,200);assert.equal(f.sale(),sale);
 const p=await f.proof();assert.equal(p.paymentVerified,true);assert.equal(sale.posReceived.uid,'staff');
 const summary=nativePosSessionPatch({currency:'JPY'},sale,'pos');assert.equal(summary.salesSummary.netSalesJPY,800);
 assert.deepEqual((await f.proof(p.businessProof)).businessProof,p.businessProof);
 f.principal.uid='other';await assert.rejects(f.proof());f.principal.uid='staff';sale.netSales++;await assert.rejects(f.proof());
});
test('stale approval, forged price, competing Stripe record or old writer keep sale unwritten',async()=>{
 const f=setup(),r=await f.post();f.req.native.orderDiscount=0;
 assert.equal((await f.post(r.body.binding)).status,409);f.req.native.items[0].unitPrice=1;
 assert.equal((await f.post()).status,409);f.req.native.items[0].unitPrice=1000;
 f.rows.set('stripePayments/t',{});assert.equal((await f.post()).status,409);f.rows.delete('stripePayments/t');
 f.state.legacyWriterDisabled=false;assert.equal((await f.post()).status,409);assert(!f.sale());
});
test('Stripe prepare uses server evidence only and never stores manual receipt',async()=>{
 const f=setup('stripe');delete f.req.receiptReview;assert.equal((await f.post()).status,409);
 f.rows.set('stripePayments/t',{checkoutSessionId:'cs_test'});assert.equal((await f.post()).status,200);
 assert.equal(f.sale().providerPaymentIntentId,'pi_test');assert.equal(f.sale().posReceived,undefined);
});
