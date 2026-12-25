import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPosPreparationReader} from './pos-prepare-reader.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(){
 const flags={},line={stock:'accessory',sku:{designId:'d1',quantityField:'piercing'},expectedQuantity:2,quantity:1};
 const rows=new Map([['salesTransactions/sale1',{status:'isolated_pending',sessionId:'s1',netSales:550,currency:'JPY',inventoryLines:[line]}],
 ['salesSessions/s1',{status:'open'}],['accessoryStock/shared',{inventoryRevision:3,qty:2}],['inventoryReservationAuthorities/accessory',{}]]);
 const get=async p=>({exists:rows.has(p),data:()=>structuredClone(rows.get(p))});
 const db={projectId:'demo-icelolly-method-b',doc:p=>p,runTransaction:async(fn,opts)=>{assert.deepEqual(opts,{readOnly:true});return fn({get,getAll:(...ps)=>Promise.all(ps.map(get))});}};
 const prepare=createPosPreparationReader({db,projectId:db.projectId,pendingStatus:'isolated_pending',
  inventory:{hash,revision:r=>r.inventoryRevision,target:r=>({cell:r,field:'qty'}),normalize:x=>x,assertReservationAuthority:a=>{if(!a.exists)throw Error('authority');}},
  authorizeSession:async p=>p.uid==='operator'&&!flags.deny,
  readCommercialProof:async({sale,sourceId})=>{assert.equal(sourceId,'sale1');return {saleHash:flags.stale?'bad':hash(sale),currency:'JPY',netSales:flags.price?1:550,
   inventoryLines:flags.sku?[]:sale.inventoryLines,paymentVerified:!flags.unpaid};}});
 return {rows,flags,prepare,call:()=>prepare({uid:'operator'},{action:'pos',transactionId:'sale1',native:{netSales:1,inventoryLines:[]}})};
}
test('prepare derives full persisted sale and stock revisions, never browser price or SKU',async()=>{
 const f=fixture(),before=hash([...f.rows]);const p=await f.call();assert.equal(p.lines.length,1);assert.deepEqual(p.expected,{accessory:3});
 assert.equal(hash([...f.rows]),before);
});
test('missing price/payment/SKU proof, changed snapshot, session access and stock authority deny preparation',async()=>{
 for(const flag of ['stale','price','sku','unpaid','deny']){const f=fixture();f.flags[flag]=true;await assert.rejects(f.call());}
 const f=fixture();f.rows.delete('inventoryReservationAuthorities/accessory');await assert.rejects(f.call());
});
test('cancel prepares current revisions without treating original quantity as current, closed sessions remain blocked',async()=>{
 const f=fixture();f.rows.get('salesTransactions/sale1').status='completed';f.rows.get('accessoryStock/shared').qty=1;
 const r={action:'cancel',transactionId:'sale1'};assert.deepEqual((await f.prepare({uid:'operator'},r)).lines,[]);
 f.rows.get('salesSessions/s1').status='closed';await assert.rejects(f.prepare({uid:'operator'},r));
});
