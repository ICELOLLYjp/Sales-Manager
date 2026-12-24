// Local operator only. No CLI, HTTP handler or production fallback. Requires
// authenticated HPOS/TEST payment readback; never accepts browser payloads.
import * as inventory from './inventory.mjs';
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
    return await verifyPos151({local,posToken,data,fresh,verify,initial:3});
  }finally{await rt.close()}
}

async function verifyPos151({local,posToken,data,fresh,verify,initial}){
    for(const [index,action] of ['pos','cancel'].entries()){
      const operationId='pos151-'+action;
      const op={version:1,operationId,action,sourceId,expected:{tshirt:initial+index},lines:index?[]:[line]};
      fresh();const r=await executeOperation(local,posToken,op);
      check(!r.replayed&&r.status==='committed'&&r.operationId===operationId);
      const [row,lock,receipt,run]=await Promise.all([sale,'transactionLocks/operations-'+action+'-'+sourceId,
        'inventoryWriteReceipts/'+operationId,session].map(data));
      check(row.sessionId===sessionId&&row.status===(index?'voided':'completed')&&row.inventoryOperationId==='pos151-pos'&&
        (!index||row.inventoryCancelOperationId===operationId)&&row.netAmount===6380&&row.currency==='JPY'&&
        run.inventoryLastOperationId===operationId&&lock.operationId===operationId&&lock.intent===receipt.intent&&
        receipt.intent===hash(op)&&receipt.resultHash===hash(receipt.result)&&receipt.result.operationId===operationId);
      await verify(initial+index+1,index,0);
    }
    return {status:'voided',quantityDelta:0,eventDelta:0,ecDelta:0,activeSalesDelta:0};
}

// Same Method B emulator and POS writer. SG uses its real isolated EC
// transitions, never the domestic fixture's second reservation sequence.
export async function runSG151({seed,expectedSeedHash,inputHash,until,ecToken,posToken,runStaging}){
  const fresh=()=>{
    assertIsolated();
    check(PROJECT==='demo-icelolly-method-b'&&Number.isSafeInteger(until)&&
      until<=1798149600&&Math.floor(Date.now()/1000)<until);
  };
  fresh();
  const v=structuredClone(seed);
  check(typeof runStaging==='function'&&hash(v)===expectedSeedHash&&/^[a-f0-9]{64}$/.test(inputHash)&&
    v.inputHash===inputHash&&v.host==='127.0.0.1:8087'&&v.database==='(default)'&&v.project===PROJECT&&
    v.createOnly===true&&v.requiresReconciledAt===true&&Object.keys(v.documents).length===2);
  const master=v.documents[path],a=v.documents[authority],p=a.production,ledger=master.inventoryReservations;
  const empty=b=>b.limit===1&&b.held===0&&b.confirmed===0;
  check(master.inventoryRevision===1&&hash(master.inventory_v2)===hash({TEST:{SQUIDS:{NATURAL:{L:{qty:0}}}}})&&
    ledger.complete===true&&ledger.entries.length===0&&hash(ledger)===a.ledgerHash&&
    a.reconciliationId==='sg151-'+inputHash.slice(0,16)&&p.reconciliationId===a.reconciliationId&&
    p.active===false&&p.revision===1&&p.validUntil===until&&Object.keys(p.products).length===1&&
    Object.keys(p.materials).length===1&&Object.keys(p.days).length===1&&
    empty(p.materials[p.products[hash(ec)].materialHash])&&empty(p.days['2027-01-11'])&&
    p.days['2027-01-11'].shipDate==='2027-01-12');
  const rt=runtime(),db=rt.db;
  let created=false;
  try{
    check(db.projectId===PROJECT&&db.databaseId==='(default)');
    for(const [token,uid,kind] of [[ecToken,PRODUCERS.ec,'ec'],[posToken,OPERATIONS_ACTOR,'operations']]){
      const c=await rt.auth.verifyIdToken(token,true);
      check(c.uid===uid&&c.email_verified===true&&c.inventoryProducer===kind);
    }
    const collections=(await db.listCollections()).map(c=>c.id).sort();
    const data=async name=>{const s=await db.doc(name).get();check(s.exists);return s.data()};
    const local={auth:rt.auth,db:{projectId:PROJECT,doc:p=>db.doc(p),runTransaction:fn=>db.runTransaction(fn,{maxAttempts:1})}};
    ledger.entries.push({id:commitmentId(event),kind:'event',state:'confirmed',quantity:1,sku:pos});
    master.inventory_v2.TEST.POS151={NATURAL:{L:{qty:1}}};
    master.inventoryReservationAuthority=1;
    a.ledgerHash=hash(ledger);a.reconciledAt=Timestamp.now();
    const expected=[master,a,{status:'open'},{status:'isolated_pending',sessionId,inventoryLines:[line],netAmount:6380,currency:'JPY'}];
    const refs=[path,authority,session,sale].map(name=>db.doc(name));
    if(!collections.length){
      const batch=db.batch();
      refs.forEach((ref,i)=>batch.create(ref,expected[i]));
      fresh();await batch.commit();
    }else check(hash(collections)===hash(refs.map(ref=>ref.parent.id).sort()));
    const verify=async(rev,qty)=>{
      fresh();
      const m=await data(path),snap=await db.doc(authority).get();
      const x=assertReservationAuthority(snap,m.inventoryReservations,path);
      check(m.inventoryRevision===rev&&x.reconciliationId===a.reconciliationId&&
        hash(x.production)===hash({...p,revision:rev===1?1:4,active:rev===1}));
      for(const [sku,physical,held] of [[ec,0,0],[pos,qty,qty]]){
        const op={version:1,operationId:'verify151',stock,sku,expectedRevision:rev,expectedQuantity:physical,quantity:1};
        const {cell,field}=target(m,op),floor=reservationFloor(m.inventoryReservations,op);
        check(cell[field]===physical&&floor.ec===0&&floor.event===held&&floor.total===held);
      }
    };
    await db.runTransaction(async tx=>{
      fresh();const ref=db.doc(authority),snap=await tx.get(ref);
      const x=assertReservationAuthority(snap,ledger,path);
      check(hash(x.production)===hash(p)&&x.reconciliationId===a.reconciliationId);
      const rows=await tx.getAll(...refs);
      for(const [i,row] of rows.entries()){
        check(row.exists);
        const value=row.data();
        if(i===1){check(value.reconciledAt instanceof Timestamp);value.reconciledAt=a.reconciledAt}
        check(hash(value)===hash(expected[i]));
      }
      created=true;
      tx.update(ref,{'production.active':true});
    },{maxAttempts:1});
    await verify(1,1);
    const result=await runStaging({db,inventory,assertIsolated});
    fresh();const o=result.pending;
    check(result.status==='refunded'&&result.inventory==='restored'&&o.orderId===result.orderId&&
      Number.isSafeInteger(o.orderId)&&o.orderId>0&&o.siteId==='staging-classic-synthetic'&&
      o.country==='SG'&&o.service==='EMS'&&o.currency==='JPY'&&o.total===8280&&o.goods===6380&&
      o.shipping===1900&&o.tax===0&&o.paid===false&&o.status==='pending'&&o.bridge===false&&
      o.parentId===150&&o.variationId===151&&o.quantity===1&&
      result.receiptKey==='purchaseReceipts/hold_'+hash({site:o.siteId,operation:'SG151',orderId:o.orderId}));
    await db.runTransaction(async tx=>{
      fresh();const ref=db.doc(authority);
      const [snap,r]=await tx.getAll(ref,db.doc(result.receiptKey));
      const x=assertReservationAuthority(snap,ledger,path),row=r.data();
      check(row.state==='restored'&&row.revision===4&&row.binding===result.binding&&row.authority===a.reconciliationId&&
        row.ackHash===result.refund&&row.previous===result.confirmed&&row.confirmation===result.confirmed&&
        row.confirmation!==row.ackHash&&row.ledgerHash===a.ledgerHash&&/^pi_[a-zA-Z0-9]+$/.test(row.pi)&&
        hash(row.pi)===result.piHash&&hash(x.production)===row.after&&row.after===hash({...p,active:true,revision:4}));
      tx.update(ref,{'production.active':false});
    },{maxAttempts:1});
    await verify(4,1);
    const posResult=await verifyPos151({local,posToken,data,fresh,verify,initial:4});
    return {orderId:o.orderId,refund:result.status,inventory:result.inventory,pos:posResult};
  }finally{
    try{
      if(created){
        assertIsolated();
        const ref=db.doc(authority),snap=await ref.get();
        check(snap.data().reconciliationId===a.reconciliationId);
        if(snap.data().production.active===true)
          await ref.update({'production.active':false},{lastUpdateTime:snap.updateTime});
        check((await ref.get()).data().production.active===false);
      }
    }finally{await rt.close()}
  }
}
