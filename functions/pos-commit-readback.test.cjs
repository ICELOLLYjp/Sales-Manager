const {test}=require('node:test'),assert=require('node:assert/strict');
const {markPosSaleCommitted}=require('./pos-commit-readback.cjs');
function fixture(){
 const rows=new Map([['salesTransactions/t1',{status:'completed',inventoryOperationId:'op1',sessionId:'s1',currency:'JPY',netSales:800}],['stripePayments/t1',{transactionId:'t1',salesSessionId:'s1',currency:'JPY',amount:800,committed:false}],['tshirtStock/master',{inventoryReservations:{}}],['accessoryStock/shared',{}],
 ['inventoryWriteReceipts/op1',{schema:'operations-server-v1',intent:'i1',operation:{sourceId:'t1',action:'pos',operationId:'op1'},result:{status:'committed',operationId:'op1',intent:'i1'},businessProof:{schema:'pos-commercial-v1',sessionId:'s1'}}],['transactionLocks/operations-pos-t1',{operationId:'op1',intent:'i1'}]]);
 let writes=0,lost=false;const tx={getAll:async(...ps)=>ps.map(p=>({exists:rows.has(p),data:()=>rows.get(p)})),set:(p,v)=>{writes++;rows.set(p,{...rows.get(p),...v});}};
 const db={collection:c=>({doc:id=>c+'/'+id}),runTransaction:async fn=>{const r=await fn(tx);if(lost){lost=false;throw Error('lost ACK');}return r;}};
 return {rows,writes:()=>writes,lose:()=>lost=true,run:()=>markPosSaleCommitted({db,transactionId:'t1',timestamp:()=>123})};
}
test('existing paid-sale callback requires matching receipt and lock in shared mode',async()=>{
 for(const change of ['missing','wrong-sale','voided','wrong-lock']){const f=fixture();if(change==='missing')f.rows.delete('inventoryWriteReceipts/op1');if(change==='wrong-sale')f.rows.get('inventoryWriteReceipts/op1').operation.sourceId='other';if(change==='voided')f.rows.get('salesTransactions/t1').status='voided';if(change==='wrong-lock')f.rows.get('transactionLocks/operations-pos-t1').operationId='other';await assert.rejects(f.run());assert.equal(f.writes(),0);}
});
test('callback ACK loss reads back existing committed flag without duplicate writes',async()=>{
 const f=fixture();f.lose();await assert.rejects(f.run(),/lost ACK/);assert.deepEqual(await f.run(),{committed:true});assert.equal(f.writes(),1);
});
