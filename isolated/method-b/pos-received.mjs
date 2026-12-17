import {commercialSale} from './pos-commercial-reader.mjs';
const fail=()=>{throw Error('pos-receipt-unavailable');};
const manual=s=>['manual','cash','external_terminal'].includes(s.paymentMethod)&&!s.paymentProvider&&!s.providerPaymentIntentId&&!s.providerCheckoutSessionId;
const valid=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);

// Called only after Firebase token revocation and staff checks in the existing API.
// The confirmation is tied to the displayed server amount, currency and full sale.
export function createReceivedPayment({db,hash,staff,policy,pendingStatus,serverTimestamp,stripeReader,projectId,stage}){
 const guard=async(tx,p)=>{
  const state=await policy(tx);
  if(state?.projectId!==projectId||state.commonWriterOnly!==true||state.legacyWriterDisabled!==true||
    state.restoreCurrent!==true||!valid(p?.uid)||await staff(p)!==true)fail();
 };
 const confirm=async(p,r)=>db.runTransaction(async tx=>{
  if(r.action!=='pos'||!valid(r.transactionId)||!valid(r.sessionId))fail();
  await guard(tx,p);
  const ref=db.doc('salesTransactions/'+r.transactionId),snap=await tx.get(ref);
  const [session,payment]=await tx.getAll(db.doc('salesSessions/'+r.sessionId),db.doc('stripePayments/'+r.transactionId));
  if(!session.exists||session.data().status!=='open')fail();
  const s=snap.exists?snap.data():await stage(tx,p,r,session.data());
  if(s.currency!==session.data().currency||s.status!==pendingStatus||s.inventoryOperationId||s.sessionId!==r.sessionId||
    s.createdByUid!==p.uid||s.transactionId!==r.transactionId||!r.native)fail();
  const requestHash=hash(r.native);
  if(snap.exists&&s.requestHash!==requestHash)fail();
  if(r.stripeStage===true){
   if(!payment.exists||s.paymentMethod!=='stripe'||s.posReceived!==undefined)fail();
   const proof=await stripeReader({tx,sourceId:r.transactionId,sale:s,commercialHash:hash(commercialSale(s))});
   if(proof.verified!==true)fail();
   if(!snap.exists)tx.create(ref,{...s,requestHash,createdAt:serverTimestamp(),providerPaymentIntentId:proof.evidenceId,
     providerCheckoutSessionId:payment.data().checkoutSessionId,providerPaymentStatus:'paid'});
   return {status:'staged'};
  }
  if(s.status!==pendingStatus||s.inventoryOperationId||s.sessionId!==r.sessionId||!manual(s)||
   !Number.isFinite(s.netSales)||s.netSales<0||!/^[A-Z]{3}$/.test(s.currency))fail();
  if(payment.exists)fail();
  const h=hash(commercialSale(s));
  const evidence={sourceId:r.transactionId,sessionId:s.sessionId,uid:p.uid,commercialHash:h,currency:s.currency,netSales:s.netSales,method:s.paymentMethod};
  if(r.received===undefined)return {status:'confirm-receipt',sourceId:r.transactionId,sessionId:s.sessionId,method:s.paymentMethod,currency:s.currency,netSales:s.netSales,binding:hash(evidence)};
  if(r.received!==hash(evidence))fail();
  if(s.posReceived!==undefined){
   const {receivedAt,...old}=s.posReceived;if(!receivedAt||hash(old)!==hash(evidence))fail();
  }else{
   const posReceived={...evidence,receivedAt:serverTimestamp()};
   if(snap.exists)tx.update(ref,{posReceived});
   else tx.create(ref,{...s,requestHash,createdAt:serverTimestamp(),posReceived});
  }
  return {status:'received'};
 });
 const read=async c=>{
  const {tx,principal,sourceId,sale,commercialHash,action}=c;
  if(!manual(sale)){if(sale.paymentMethod!=='stripe'||sale.posReceived!==undefined)fail();return stripeReader(c);}
  await guard(tx,principal);
  if((await tx.get(db.doc('stripePayments/'+sourceId))).exists)fail();
  const {receivedAt,...e}=sale.posReceived??{};
  if(!receivedAt||!valid(e.uid)||(action==='pos'&&e.uid!==principal.uid)||e.sourceId!==sourceId||e.sessionId!==sale.sessionId||
    e.currency!==sale.currency||e.netSales!==sale.netSales||e.method!==sale.paymentMethod||e.commercialHash!==commercialHash)fail();
  return {sourceId,sessionId:sale.sessionId,currency:sale.currency,netSales:sale.netSales,commercialHash,verified:true,evidenceId:hash(e)};
 };
 return {confirm,read};
}
