const fail=()=>{throw Error('pos-native-business-unavailable');};
const money=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const normalizedItems=items=>items.map(i=>Object.fromEntries(['lineId','category','label','quantity','unitPrice','trackingMode','variantId','inventoryKey','setDiscount','manualDiscount','setOffer'].map(k=>[k,i[k]??null])));

// Reuses the existing server-side allowed-email policy (STRIPE_ALLOWED_EMAILS),
// with current Admin Auth user status. A browser's allowed-user flag is ignored.
export function createPosStaffAuthorizer({auth,readAllowedEmails}) {
 if(typeof auth?.getUser!=='function'||typeof readAllowedEmails!=='function')fail();
 return async principal=>{
  if(!id(principal?.uid))return false;
  const u=await auth.getUser(principal.uid),values=await readAllowedEmails();
  if(!Array.isArray(values)||!values.length||values.some(e=>typeof e!=='string'||!e.includes('@')))return false;
  return u.uid===principal.uid&&u.disabled!==true&&u.emailVerified===true&&typeof u.email==='string'&&
    values.map(e=>e.trim().toLowerCase()).includes(u.email.trim().toLowerCase());
 };
}

// Existing Stripe Checkout, read only: do NOT call stripeGetCheckoutStatus,
// which also writes the cached payment row. Never create/confirm/refund here.
export function createPosStripeEvidenceReader({db,stripe,accountId,livemode,hash}) {
 if(!/^acct_[A-Za-z0-9]+$/.test(accountId??'')||typeof livemode!=='boolean'||typeof hash!=='function'||
  ![db?.doc,stripe?.accounts?.retrieve,stripe?.checkout?.sessions?.retrieve,stripe?.paymentIntents?.retrieve].every(f=>typeof f==='function'))fail();
 return async({tx,sourceId,sale,commercialHash})=>{
  if(!id(sourceId))fail();const snap=await tx.get(db.doc('stripePayments/'+sourceId));if(!snap.exists)fail();const r=snap.data();
  const scale=['JPY','KRW'].includes(sale.currency)?1:100;
  if(!['JPY','TWD','HKD','SGD','KRW','THB','USD'].includes(sale.currency)||!money(sale.netSales)||!Number.isSafeInteger(Math.round(sale.netSales*scale)))fail();
  const minor=Math.round(sale.netSales*scale);
  if(r.transactionId!==sourceId||r.salesSessionId!==sale.sessionId||r.currency!==sale.currency||r.amount!==sale.netSales||r.amountMinor!==minor||
   r.livemode!==livemode||!/^cs_[A-Za-z0-9_]+$/.test(r.checkoutSessionId??'')||r.salePayload?.transactionId!==sourceId||r.salePayload.sessionId!==sale.sessionId||
   r.salePayload.orderDiscount!==sale.orderDiscount||hash(normalizedItems(r.salePayload.items??[]))!==hash(normalizedItems(sale.items)))fail();
  const account=await stripe.accounts.retrieve();if(account?.id!==accountId)fail();
  const session=await stripe.checkout.sessions.retrieve(r.checkoutSessionId);
  const piId=typeof session?.payment_intent==='string'?session.payment_intent:session?.payment_intent?.id;
  if(!/^pi_[A-Za-z0-9]+$/.test(piId??'')||(r.paymentIntentId!==null&&r.paymentIntentId!==undefined&&r.paymentIntentId!==piId))fail();
  const pi=await stripe.paymentIntents.retrieve(piId);
  if(session.id!==r.checkoutSessionId||session.livemode!==livemode||session.mode!=='payment'||session.status!=='complete'||session.payment_status!=='paid'||
   session.client_reference_id!==sourceId||session.metadata?.transactionId!==sourceId||session.metadata.salesSessionId!==sale.sessionId||
   session.amount_total!==minor||session.currency!==sale.currency.toLowerCase()||pi.id!==piId||pi.livemode!==livemode||pi.status!=='succeeded'||
   pi.amount!==minor||pi.amount_received!==minor||pi.currency!==sale.currency.toLowerCase()||pi.metadata?.transactionId!==sourceId||pi.metadata.salesSessionId!==sale.sessionId)fail();
  return {sourceId,sessionId:sale.sessionId,currency:sale.currency,netSales:sale.netSales,commercialHash,verified:true,evidenceId:pi.id};
 };
}

// Same arithmetic as native normalizeItems/allocateOrderDiscount: set then
// manual then proportional order discount; no newly invented discount limits.
// Only the already-authorized staff member may approve manual/order discounts.
export function createPosDiscountVerifier({authorizeStaff}) {
 if(typeof authorizeStaff!=='function')fail();
 return async({principal,sale})=>{
  if(await authorizeStaff(principal)!==true||!Array.isArray(sale.items)||!money(sale.orderDiscount))return false;
  let gross=0,set=0,manual=0,before=0;
  for(const i of sale.items){
   if(!Number.isSafeInteger(i.quantity)||i.quantity<1||![i.unitPrice,i.setDiscount,i.manualDiscount].every(money))return false;
   const g=i.quantity*i.unitPrice;if(!money(g)||i.setDiscount>g||i.manualDiscount>g-i.setDiscount)return false;
   const n=g-i.setDiscount-i.manualDiscount;
   if(i.grossLineTotal!==g||i.lineDiscountBeforeOrder!==i.setDiscount+i.manualDiscount||i.netBeforeOrder!==n)return false;
   gross+=g;set+=i.setDiscount;manual+=i.manualDiscount;before+=n;
  }
  if(sale.orderDiscount>before)return false;
  let allocated=0;const eligible=sale.items.filter(i=>i.netBeforeOrder>0);let index=0;
  for(const i of sale.items){let a=0;if(i.netBeforeOrder>0){a=++index===eligible.length?sale.orderDiscount-allocated:sale.orderDiscount*(i.netBeforeOrder/before);a=Math.max(0,Math.min(a,i.netBeforeOrder));allocated+=a;}
   if(i.orderDiscountAllocated!==a||i.totalLineDiscount!==i.setDiscount+i.manualDiscount+a||i.netLineTotal!==i.netBeforeOrder-a)return false;
  }
  return sale.grossSales===gross&&sale.setDiscount===set&&sale.lineDiscount===manual&&sale.discount===set+manual+sale.orderDiscount&&sale.netSales===before-sale.orderDiscount;
 };
}

// Transaction reads the session before this pure projection. Existing receipt
// replay bypasses writes, so counters change exactly once with stock and sale.
export function nativePosSessionPatch(session,sale,action) {
 if(!['pos','cancel'].includes(action)||session.currency!==sale.currency)fail();
 const sign=action==='pos'?1:-1,summary={...(session.salesSummary??{})};
 const values=Object.fromEntries(['grossSales','setDiscount','lineDiscount','orderDiscount','discount','netSales'].map(k=>[k,sale[k]]));
 values.transactionCount=1;values.itemCount=sale.items.reduce((n,i)=>n+i.quantity,0);
 for(const k of ['grossSales','setDiscount','lineDiscount','orderDiscount','discount','netSales'])if(sale[k+'JPY']!==null&&sale[k+'JPY']!==undefined)values[k+'JPY']=sale[k+'JPY'];
 for(const [k,v] of Object.entries(values)){if(!money(v)||!money(summary[k]??0))fail();const n=(summary[k]??0)+sign*v;if(!money(n))fail();summary[k]=n;}
 const sold={...(session.inventoryCount?.soldByVariant??{})};
 for(const i of sale.items){if(!id(i.variantId))fail();const old=sold[i.variantId]??0;if(!Number.isSafeInteger(old)||old<0)fail();const n=old+sign*i.quantity;if(!Number.isSafeInteger(n)||n<0)fail();sold[i.variantId]=n;}
 return {salesSummary:summary,'inventoryCount.soldByVariant':sold};
}
