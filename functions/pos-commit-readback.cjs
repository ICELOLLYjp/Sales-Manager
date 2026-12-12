'use strict';
// Existing Stripe "sale committed" callback. In shared mode, sale existence
// alone is insufficient; read the native sale, operation receipt and lock in
// the same transaction before updating the existing payment cache.
exports.markPosSaleCommitted = async function({db,transactionId,timestamp}) {
 const fail=()=>{throw Error('pos-sale-commit-unverified');};
 if(typeof transactionId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(transactionId)||typeof timestamp!=='function')fail();
 return db.runTransaction(async tx=>{
  const saleRef=db.collection('salesTransactions').doc(transactionId),paymentRef=db.collection('stripePayments').doc(transactionId);
  const [sale,payment,tshirt,accessory]=await tx.getAll(saleRef,paymentRef,db.collection('tshirtStock').doc('master'),db.collection('accessoryStock').doc('shared'));
  if(!sale.exists||!payment.exists)fail();const row=sale.data(),pay=payment.data();
  const shared=[tshirt,accessory].some(s=>s.exists&&['inventoryReservations','inventoryReservationAuthority'].some(k=>Object.hasOwn(s.data(),k)));
  if(shared){
   if(row.status!=='completed'||typeof row.inventoryOperationId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(row.inventoryOperationId)||
     pay.transactionId!==transactionId||pay.salesSessionId!==row.sessionId||pay.currency!==row.currency||pay.amount!==row.netSales)fail();
   const [receipt,lock]=await tx.getAll(db.collection('inventoryWriteReceipts').doc(row.inventoryOperationId),db.collection('transactionLocks').doc('operations-pos-'+transactionId));
   if(!receipt.exists||!lock.exists)fail();const r=receipt.data(),l=lock.data();
   if(r.schema!=='operations-server-v1'||r.operation?.sourceId!==transactionId||r.operation.action!=='pos'||r.operation.operationId!==row.inventoryOperationId||
     r.result?.status!=='committed'||r.result.operationId!==row.inventoryOperationId||r.result.intent!==r.intent||
     r.businessProof?.schema!=='pos-commercial-v1'||r.businessProof.sessionId!==row.sessionId||l.operationId!==row.inventoryOperationId||l.intent!==r.intent)fail();
  }
  if(pay.committed===true)return {committed:true};
  tx.set(paymentRef,{committed:true,committedAt:timestamp(),updatedAt:timestamp()},{merge:true});return {committed:true};
 });
};
