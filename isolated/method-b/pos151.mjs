// Local operator only. No CLI, HTTP handler or production fallback. Requires
// authenticated HPOS/TEST payment readback; never accepts browser payloads.
import {Timestamp} from 'firebase-admin/firestore';
import {assertIsolated,runtime,PROJECT} from './runtime.mjs';
import {hash,target,reservationFloor,assertReservationAuthority} from './inventory.mjs';
import {produceReservation,commitmentId,PRODUCERS} from './reservations.mjs';
import {executeOperation,OPERATIONS_ACTOR} from './operations.mjs';

const check=x=>{if(!x)throw Error('isolated-151-stop-readback-only')};
const stock='tshirt',path='tshirtStock/master',authority='inventoryReservationAuthorities/tshirt';
const ec={bodyId:'TEST',designId:'SQUIDS',colorId:'NATURAL',sizeId:'L'};
const pos={...ec,designId:'POS151'},sessionId='session-test151',sourceId='sale-test151';
const event={kind:'event',stock,sku:pos,source:{namespace:'session',documentId:sessionId,lineId:hash({stock,sku:pos})}};
const line={stock,sku:pos,expectedQuantity:1,quantity:1};
const sale='salesTransactions/'+sourceId,session='salesSessions/'+sessionId;

export async function run151({readVerified,ecToken,posToken,until}){
  assertIsolated();
  check(PROJECT==='demo-icelolly-method-b'&&typeof readVerified==='function'&&Number.isSafeInteger(until)&&until<=1797525360);
  const fresh=()=>{assertIsolated();check(Math.floor(Date.now()/1000)<until)};
  fresh();
  const proof=await readVerified();
  check(proof.siteId==='staging-classic-synthetic'&&proof.parentId===150&&proof.variationId===151&&
    proof.quantity===1&&Number.isSafeInteger(proof.orderId)&&proof.orderId>0&&proof.goods===6380&&
    proof.total===6690&&proof.shipping===310&&proof.tax===608&&proof.currency==='JPY'&&
    proof.livemode===false&&proof.accountId==='acct_1UOS0SQjUfDYhMZU'&&/^pi_[A-Za-z0-9]+$/.test(proof.paymentIntentId)&&
    proof.originalStatus==='succeeded'&&proof.refunded===6690&&proof.refundStatus==='succeeded'&&
    proof.refundPi===proof.paymentIntentId&&proof.signedReadback===true&&proof.bridge===false&&proof.stopped===true);
  const rt=runtime(),db=rt.db;
  try{
    check(db.projectId===PROJECT);
    for(const [token,uid,kind] of [[ecToken,PRODUCERS.ec,'ec'],[posToken,OPERATIONS_ACTOR,'operations']]){
      const c=await rt.auth.verifyIdToken(token,true);
      check(c.uid===uid&&c.email_verified===true&&c.inventoryProducer===kind);
    }
    const data=async p=>{const s=await db.doc(p).get();check(s.exists);return s.data()};
    check((await db.listCollections()).length===0);
    const ledger={schema:'inventory-reservations-v1',complete:true,entries:[
      {id:commitmentId(event),kind:'event',state:'confirmed',quantity:1,sku:pos}]};
    // Only an empty isolated fixture. Atomic create; no clears, updates or import from live stock.
    const batch=db.batch();
    batch.create(db.doc(path),{inventoryRevision:0,inventoryReservationAuthority:1,inventoryReservations:ledger,
      inventory_v2:{TEST:{SQUIDS:{NATURAL:{L:{qty:1}}},POS151:{NATURAL:{L:{qty:1}}}}}});
    batch.create(db.doc(authority),{schema:'reservation-authority-v1',path,ledgerHash:hash(ledger),
      ecComplete:true,eventComplete:true,reconciliationId:'isolated-test151',reconciledAt:Timestamp.now()});
    batch.create(db.doc(session),{status:'open'});
    batch.create(db.doc(sale),{status:'isolated_pending',sessionId,inventoryLines:[line],netAmount:6380,currency:'JPY'});
    fresh();await batch.commit();
    const local={auth:rt.auth,db:{projectId:PROJECT,doc:p=>db.doc(p),runTransaction:fn=>db.runTransaction(fn,{maxAttempts:1})}};
    const verify=async(revision,quantity,held)=>{
      const row=await data(path);
      check(row.inventoryRevision===revision);
      assertReservationAuthority(await db.doc(authority).get(),row.inventoryReservations,path);
      for(const [sku,physical,reserved] of [[ec,1,held],[pos,quantity,quantity]]){
        const op={stock,sku,version:1,operationId:'verify151',expectedRevision:revision,expectedQuantity:physical,quantity:1};
        const {cell,field}=target(row,op);
        const floor=reservationFloor(row.inventoryReservations,op);
        check(cell[field]===physical&&floor.total===reserved&&floor.ec===(sku===ec?held:0));
      }
    };
    await verify(0,1,0);
    const source={namespace:'staging-classic-synthetic',documentId:String(proof.orderId),lineId:'151'};
    for(const [index,action] of ['hold','confirm','release'].entries()){
      const operationId='ec151-'+action;
      const input={version:1,operationId,stock,sku:ec,expectedQuantity:1,expectedRevision:index,quantity:1,kind:'ec',source,action};
      fresh();const result=await produceReservation(local,ecToken,input);
      const receipt=await data('inventoryWriteReceipts/'+operationId);
      check(result.replayed===false&&result.operationId===operationId&&receipt.intent===hash(input)&&
        receipt.result.operationId===operationId&&receipt.result.revision===index+1&&
        receipt.result.ledger.entries.find(x=>x.id===commitmentId(input))?.state===['held','confirmed','released'][index]);
      await verify(index+1,1,index===2?0:1);
    }
    for(const [index,action] of ['pos','cancel'].entries()){
      const operationId='pos151-'+action;
      const op={version:1,operationId,action,sourceId,expected:{tshirt:3+index},lines:index?[]:[line]};
      fresh();const r=await executeOperation(local,posToken,op);
      check(!r.replayed&&r.status==='committed'&&r.operationId===operationId);
      const [row,lock,receipt,run]=await Promise.all([sale,'transactionLocks/operations-'+action+'-'+sourceId,
        'inventoryWriteReceipts/'+operationId,session].map(data));
      check(row.sessionId===sessionId&&row.status===(index?'voided':'completed')&&row.inventoryOperationId==='pos151-pos'&&
        (!index||row.inventoryCancelOperationId===operationId)&&row.netAmount===6380&&row.currency==='JPY'&&
        run.inventoryLastOperationId===operationId&&lock.operationId===operationId&&lock.intent===receipt.intent&&
        receipt.intent===hash(op)&&receipt.resultHash===hash(receipt.result)&&receipt.result.operationId===operationId);
      await verify(index+4,index,0);
    }
    return {status:'voided',quantityDelta:0,eventDelta:0,ecDelta:0,activeSalesDelta:0};
  }finally{await rt.close()}
}
