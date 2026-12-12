import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createPosStaffAuthorizer,createPosStripeEvidenceReader,createPosDiscountVerifier,nativePosSessionPatch} from './pos-native-business.mjs';
import {verifyPosCommit,commercialSale} from './pos-commercial-reader.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sale=()=>({sessionId:'s1',currency:'JPY',grossSales:1000,setDiscount:100,lineDiscount:50,orderDiscount:50,discount:200,netSales:800,
 items:[{lineId:'l1',category:'pierce',label:'fixture',quantity:1,unitPrice:1000,trackingMode:'sku',variantId:'v1',inventoryKey:'k1',setDiscount:100,manualDiscount:50,setOffer:{quantity:0,price:0},grossLineTotal:1000,lineDiscountBeforeOrder:150,netBeforeOrder:850,orderDiscountAllocated:50,totalLineDiscount:200,netLineTotal:800}]});
test('staff authorization rereads Admin Auth status and existing allowed email list',async()=>{
 const user={uid:'u1',email:'staff@example.invalid',emailVerified:true,disabled:false};
 const authorize=createPosStaffAuthorizer({auth:{getUser:async()=>user},readAllowedEmails:async()=>['staff@example.invalid']});
 assert.equal(await authorize({uid:'u1'}),true);user.disabled=true;assert.equal(await authorize({uid:'u1'}),false);
 user.disabled=false;user.emailVerified=false;assert.equal(await authorize({uid:'u1'}),false);
});
test('Stripe evidence requires original Checkout and PI, pinned account, full amount and native sale payload',async()=>{
 const s=sale(),payment={transactionId:'t1',salesSessionId:'s1',currency:'JPY',amount:800,amountMinor:800,livemode:false,checkoutSessionId:'cs_test_fixture',paymentIntentId:'pi_fixture',salePayload:{transactionId:'t1',sessionId:'s1',orderDiscount:50,items:s.items}};
 const checkout={id:'cs_test_fixture',payment_intent:'pi_fixture',livemode:false,mode:'payment',status:'complete',payment_status:'paid',client_reference_id:'t1',metadata:{transactionId:'t1',salesSessionId:'s1'},amount_total:800,currency:'jpy'};
 const pi={id:'pi_fixture',livemode:false,status:'succeeded',amount:800,amount_received:800,currency:'jpy',metadata:checkout.metadata};let calls=0;
 const read=createPosStripeEvidenceReader({db:{doc:p=>p},hash,accountId:'acct_fixture',livemode:false,stripe:{accounts:{retrieve:async()=>({id:'acct_fixture'})},checkout:{sessions:{retrieve:async()=>{calls++;return checkout;}}},paymentIntents:{retrieve:async()=>pi}}});
 const ctx={tx:{get:async p=>{assert.equal(p,'stripePayments/t1');return {exists:true,data:()=>payment};}},sourceId:'t1',sale:s,commercialHash:'a'.repeat(64)};
 assert.equal((await read(ctx)).evidenceId,'pi_fixture');pi.amount_received=799;await assert.rejects(read(ctx));pi.amount_received=800;
 checkout.client_reference_id='other';await assert.rejects(read(ctx));checkout.client_reference_id='t1';payment.salePayload.items=[{...s.items[0],variantId:'other'}];const before=calls;await assert.rejects(read(ctx));assert.equal(calls,before);
});
test('native discount order and allocation preserved; inconsistent totals or unauthorized manual discount denied',async()=>{
 const s=sale(),verify=createPosDiscountVerifier({authorizeStaff:async()=>true});assert.equal(await verify({principal:{uid:'u1'},sale:s}),true);
 s.items[0].orderDiscountAllocated=49;assert.equal(await verify({principal:{uid:'u1'},sale:s}),false);
 assert.equal(await createPosDiscountVerifier({authorizeStaff:async()=>false})({sale:sale()}),false);
});
test('native session totals and event quantities reverse once without erasing unrelated fields',()=>{
 const s=sale(),session={currency:'JPY',salesSummary:{custom:7},inventoryCount:{soldByVariant:{}}};
 const p=nativePosSessionPatch(session,s,'pos');assert.equal(p.salesSummary.netSales,800);assert.equal(p.salesSummary.custom,7);
 const r=nativePosSessionPatch({...session,salesSummary:p.salesSummary,inventoryCount:{soldByVariant:p['inventoryCount.soldByVariant']}},s,'cancel');
 assert.equal(r.salesSummary.netSales,0);assert.equal(r.salesSummary.itemCount,0);assert.equal(r['inventoryCount.soldByVariant'].v1,0);
 assert.throws(()=>nativePosSessionPatch(session,s,'cancel'));
});
test('existing-runtime factory reuses actual all-line writer, commits counters with receipt and replays without increment',async()=>{
 let source=await readFile(new URL('./operations.mjs',import.meta.url),'utf8');source=source.replace(/^import .*;\r?\n/gm,'').replaceAll('export ','');
 class Timestamp{};class ApiError extends Error{constructor(s,c){super(c);}}
 const load=new Function('FieldValue','Timestamp','ApiError','normalize','hash','revision','target','updatedField','reservationFloor','assertReservationAuthority','assertIsolated','PROJECT','commitmentId','verifyPosCommit','commercialSale','nativePosSessionPatch',source+';return {createExistingPosOperation,executeOperation};');
 const w=load({serverTimestamp:()=>new Timestamp()},Timestamp,ApiError,x=>x,hash,r=>r.inventoryRevision,r=>({cell:r,field:'qty'}),(r,n)=>({qty:n.quantity}),()=>({total:0}),()=>{},()=>{throw Error('isolated-only');},'demo-fixture',()=> 'hold1',verifyPosCommit,commercialSale,nativePosSessionPatch);
 const s=sale(),line={stock:'accessory',sku:{designId:'d1',quantityField:'piercing'},expectedQuantity:2,quantity:1};s.status='pending';s.inventoryLines=[line];
 const rows=new Map([['salesTransactions/t1',s],['salesSessions/s1',{currency:'JPY',status:'open',salesSummary:{},inventoryCount:{soldByVariant:{}}}],['accessoryStock/shared',{qty:2,inventoryRevision:3,inventoryReservations:{entries:[{id:'hold1',kind:'event',state:'confirmed',sku:line.sku,quantity:2}]}}],['inventoryReservationAuthorities/accessory',{reconciliationId:'r1'}]]);let writes=0;
 const tx={get:async p=>({exists:rows.has(p),data:()=>rows.get(p)}),getAll:async(...ps)=>Promise.all(ps.map(p=>tx.get(p))),update:(p,v)=>{writes++;const row={...rows.get(p)};for(const [k,x] of Object.entries(v)){if(k==='inventoryCount.soldByVariant')row.inventoryCount={...row.inventoryCount,soldByVariant:x};else row[k]=x;}rows.set(p,row);},create:(p,v)=>{assert.equal(rows.has(p),false);writes++;rows.set(p,v);}};
 const rt={db:{projectId:'existing-fixture',doc:p=>p,runTransaction:fn=>fn(tx)},auth:{verifyIdToken:async()=>({uid:'writer',email_verified:true,inventoryProducer:'operations'})}};
 const reader=async({sale})=>({saleHash:hash(sale),currency:sale.currency,netSales:sale.netSales,inventoryLines:sale.inventoryLines,paymentVerified:true,businessProof:{schema:'pos-commercial-v1',sessionId:'s1',commercialHash:hash(commercialSale(sale))}});
 const run=w.createExistingPosOperation(rt,{projectId:rt.db.projectId,actorUid:'writer',pendingStatus:'pending',reader,authorize:async()=>true,readWriterPolicy:async()=>({projectId:rt.db.projectId,commonWriterOnly:true,legacyWriterDisabled:true,restoreCurrent:true})});
 const op={version:1,operationId:'op1',action:'pos',sourceId:'t1',expected:{accessory:3},lines:[line]},opts={principal:{uid:'u1'},lookupOnly:false};
 assert.equal((await run('token',op,opts)).status,'committed');assert.equal(rows.get('salesSessions/s1').salesSummary.netSales,800);
 const before=writes;assert.equal((await run('token',op,opts)).replayed,true);assert.equal(writes,before);
 await run('token',{version:1,operationId:'op2',action:'cancel',sourceId:'t1',expected:{accessory:4},lines:[]},opts);
 assert.equal(rows.get('salesSessions/s1').salesSummary.netSales,0);assert.equal(rows.get('accessoryStock/shared').qty,2);
 await assert.rejects(w.executeOperation(rt,'token',op,opts),/isolated-only/);
});
