import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createPosCommercialReader,verifyPosCommit,commercialSale} from './pos-commercial-reader.mjs';
import {createPosReceiptSaleReader} from './pos-receipt-sale-reader.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(){
 const line={stock:'accessory',sku:{designId:'d1',quantityField:'piercing'},expectedQuantity:2,quantity:1};
 const sale={status:'isolated_pending',sessionId:'s1',currency:'JPY',grossSales:550,netSales:550,orderDiscount:0,paymentMethod:'card',paymentProvider:'fixture',
  items:[{lineId:'l1',category:'pierce',variantId:'accessory__pierce__d1',sku:'accessory__pierce__d1',inventorySource:'accessory',inventoryKey:'accessory:d1|piercing',quantity:1,unitPrice:550}],inventoryLines:[line]};
 const rows=new Map([['salesSessions/s1',{status:'open'}],['accessoryStock/shared',{designs:[{id:'d1',category:'standard'}]}],['products/pierce',{prices:{JPY:550}}]]);
 const flags={},tx={get:async path=>({exists:rows.has(path),data:()=>structuredClone(rows.get(path))})},db={doc:p=>p};
 const reader=createPosCommercialReader({db,hash,authorizeSession:async p=>p.uid==='operator'&&!flags.denied,
  verifyDiscounts:async()=>!flags.discount,
  readPaymentEvidence:async({sourceId,sale,commercialHash})=>({sourceId:flags.wrongSale?'other':sourceId,sessionId:sale.sessionId,currency:sale.currency,netSales:sale.netSales,commercialHash,verified:!flags.unpaid,evidenceId:'e1'})});
 const context={tx,principal:{uid:'operator'},sourceId:'sale1',sale,action:'pos'};
 return {reader,context,flags,rows,tx,sale,line,call:()=>reader(context)};
}
test('official product price and accessory SKU read in caller transaction, proof binds complete native sale',async()=>{
 const f=fixture(),p=await f.call();assert.equal(p.businessProof.commercialHash,hash(commercialSale(f.sale)));assert.equal(p.paymentVerified,true);
 const shirt={bodyId:'Vintage',designId:'d1',colorId:'black',sizeId:'M'};
 Object.assign(f.sale.items[0],{category:'tshirt',variantId:'shirt1',sku:'shirt1',inventorySource:'tshirt',inventoryKey:'stock1',...shirt});
 f.sale.inventoryLines=[{...f.line,stock:'tshirt',sku:shirt}];
 f.rows.set('productVariants/shirt1',{productId:'tshirt',active:true,saleStatus:'active',inventorySource:'tshirt',sku:'shirt1',inventoryKey:'stock1',...shirt});
 f.rows.set('products/tshirt',{bodyPrices:{JPY:{Vintage:550}}});assert.equal((await f.call()).netSales,550);
});
test('changed price, wrong SKU, access, discount and payment evidence deny; no browser defaults',async()=>{
 for(const flag of ['denied','discount','unpaid','wrongSale']){const f=fixture();f.flags[flag]=true;await assert.rejects(f.call());}
 const f=fixture();f.rows.get('products/pierce').prices.JPY=551;await assert.rejects(f.call());
 const g=fixture();g.sale.items[0].inventoryKey='accessory:other|piercing';await assert.rejects(g.call());
});
test('commit rereads changed price after prepare; cancellation binds original sale without repricing',async()=>{
 const f=fixture(),p=await f.call(),op={action:'pos',sourceId:'sale1'};
 f.rows.get('products/pierce').prices.JPY=999;
 await assert.rejects(verifyPosCommit({reader:f.reader,hash,...f.context,op}));
 f.context.action='cancel';f.context.originalProof=p.businessProof;f.sale.status='completed';
 assert.equal((await f.call()).businessProof.pricesHash,p.businessProof.pricesHash);
 f.sale.netSales=1;await assert.rejects(f.call());
});

test('commercial receipt readback rejects changed sale totals even when receipt and operation IDs agree',async()=>{
 const f=fixture(),proof=(await f.call()).businessProof;
 const op={operationId:'op1',action:'pos',sourceId:'sale1',lines:[f.line]},intent=hash(op);
 const result={operationId:'op1',intent,status:'committed',revisions:{accessory:4}};
 Object.assign(f.sale,{status:'completed',inventoryOperationId:'op1'});
 f.rows.set('salesTransactions/sale1',f.sale);
 f.rows.set('inventoryWriteReceipts/op1',{schema:'operations-server-v1',actorUid:'actor',createdAt:123,intent,operation:op,result,resultHash:hash(result),businessProof:proof});
 f.rows.set('transactionLocks/operations-pos-sale1',{operationId:'op1',intent});
 f.tx.getAll=(...ps)=>Promise.all(ps.map(p=>f.tx.get(p)));
 const read=createPosReceiptSaleReader({db:{projectId:'fixture',doc:p=>p,runTransaction:fn=>fn(f.tx)},projectId:'fixture',actorUid:'actor',hash,isTimestamp:x=>x===123,requireCommercialProof:true});
 const run=()=>read({uid:'operator'},op,{...result,replayed:true});
 assert.equal((await run()).netSales,550);f.sale.netSales=1;await assert.rejects(run());
});

test('actual writer calls commercial guard before any write; failed payment prevents all stock/sale/receipt writes',async()=>{
 // Execute the actual operations source with dependency doubles; no Firebase
 // SDK or emulator start, auth service, stock mutation or network access.
 let source=await readFile(new URL('./operations.mjs',import.meta.url),'utf8');
 source=source.replace(/^import .*;\r?\n/gm,'').replaceAll('export ','');
 class Timestamp{};class ApiError extends Error{constructor(s,c){super(c);}}
 const load=new Function('FieldValue','Timestamp','ApiError','normalize','hash','revision','target','updatedField','reservationFloor','assertReservationAuthority','assertIsolated','PROJECT','commitmentId','verifyPosCommit','commercialSale',source+';return {executeOperation,createCommercialPosOperation};');
 const writer=load({serverTimestamp:()=>new Timestamp()},Timestamp,ApiError,x=>x,hash,r=>r.inventoryRevision,()=>{throw Error('should not reach stock write');},()=>{},()=>({total:0}),()=>{},()=>{},'demo-icelolly-method-b',()=>'',verifyPosCommit,commercialSale);
 for(const failure of ['unpaid','price','lockout']){
  const f=fixture();let writes=0,guardReads=0;
  f.rows.set('salesTransactions/sale1',f.sale);f.rows.get('accessoryStock/shared').inventoryRevision=3;
  f.rows.set('inventoryReservationAuthorities/accessory',{reconciliationId:'r1'});
  f.tx.getAll=(...ps)=>Promise.all(ps.map(p=>f.tx.get(p)));f.tx.update=f.tx.create=()=>writes++;
  const rt={db:{projectId:'demo-icelolly-method-b',doc:p=>p,runTransaction:fn=>fn(f.tx)},auth:{verifyIdToken:async()=>({uid:'fixture-operations-producer',inventoryProducer:'operations',email_verified:true})}};
  const run=writer.createCommercialPosOperation(rt,{reader:async c=>{guardReads++;return f.reader(c);},authorize:async()=>true,readWriterPolicy:async()=>({commonWriterOnly:true,legacyWriterDisabled:failure!=='lockout',restoreCurrent:true})});
  if(failure==='unpaid')f.flags.unpaid=true;if(failure==='price')f.rows.get('products/pierce').prices.JPY=999;
  await assert.rejects(run('verified-token',{version:1,operationId:'op1',action:'pos',sourceId:'sale1',expected:{accessory:3},lines:[f.line]},{lookupOnly:false,principal:{uid:'operator'}}),/commercial/);
  assert.equal(writes,0);assert.equal(guardReads,failure==='lockout'?0:1);
 }
});
