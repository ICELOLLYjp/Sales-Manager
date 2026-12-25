const fail=()=>{throw Error('pos-commercial-unavailable');};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)&&!['__proto__','prototype','constructor'].includes(x);
const amount=x=>Number.isFinite(x)&&x>=0;
export const commercialSale=row=>Object.fromEntries(['sessionId','items','currency','grossSales','netSales','setDiscount','lineDiscount','orderDiscount','discount',
 'fxRateToJPY','grossSalesJPY','netSalesJPY','setDiscountJPY','lineDiscountJPY','orderDiscountJPY','discountJPY',
 'inventoryLines','paymentMethod','paymentProvider'].map(k=>[k,row[k]??null]));

// Existing price books and exact SKU sources, read in the caller's transaction.
// Payment and discount/permission policies are mandatory trusted readers. No
// guessed cash/terminal evidence, default price or new product collection.
export function createPosPricingReader({db,hash,authorizeSession,verifyDiscounts}) {
 if(![db?.doc,hash,authorizeSession,verifyDiscounts].every(f=>typeof f==='function'))fail();
 return async({tx,principal,sourceId,sale,action,originalProof=null})=>{
  if(!id(principal?.uid)||!id(sourceId)||!id(sale?.sessionId)||!['pos','cancel'].includes(action)||
   !Array.isArray(sale.items)||!sale.items.length||sale.items.length>50||!Array.isArray(sale.inventoryLines)||
   sale.items.length!==sale.inventoryLines.length||!amount(sale.netSales)||!amount(sale.grossSales)||!/^[A-Z]{3}$/.test(sale.currency??''))fail();
  const session=await tx.get(db.doc('salesSessions/'+sale.sessionId));
  if(!session.exists||session.data().status!=='open'||await authorizeSession(principal,sale.sessionId,session.data(),tx)!==true)fail();
  const commercialHash=hash(commercialSale(sale));
  let pricesHash;
  if(action==='cancel') {
   if(originalProof===null){
    if(!id(sale.inventoryOperationId))fail();
    const receipt=await tx.get(db.doc('inventoryWriteReceipts/'+sale.inventoryOperationId));if(!receipt.exists)fail();const r=receipt.data();
    if(r.schema!=='operations-server-v1'||r.operation?.action!=='pos'||r.operation.sourceId!==sourceId||
     r.operation.operationId!==sale.inventoryOperationId||r.intent!==hash(r.operation)||r.resultHash!==hash(r.result))fail();
    originalProof=r.businessProof;
   }
   // Reversal uses the original commercial record, not today's changed prices.
   if(originalProof?.schema!=='pos-commercial-v1'||originalProof.commercialHash!==commercialHash)fail();
   pricesHash=originalProof.pricesHash;
  } else {
   const prices=[],seen=new Set();
   for(let n=0;n<sale.items.length;n++){
    const item=sale.items[n],line=sale.inventoryLines[n];
    if(!id(item.lineId)||seen.has(item.lineId)||!Number.isSafeInteger(item.quantity)||item.quantity<1||line.quantity!==item.quantity)fail();seen.add(item.lineId);
    let category=item.category,sku,priceBody;
    if(line.stock==='tshirt'){
     if(category!=='tshirt'||!id(item.variantId))fail();
     const variant=await tx.get(db.doc('productVariants/'+item.variantId));if(!variant.exists)fail();const v=variant.data();
     priceBody=v.body??v.bodyId;if(!['Vintage','Organic','MIJ'].includes(priceBody))fail();
     if(v.productId!=='tshirt'||v.active!==true||v.saleStatus!=='active'||v.inventorySource!=='tshirt'||v.sku!==item.sku||v.inventoryKey!==item.inventoryKey)fail();
     sku=Object.fromEntries(['bodyId','designId','colorId','sizeId'].map(k=>[k,v[k]]));
     if(Object.entries(sku).some(([k,value])=>typeof value!=='string'||!value||value!==item[k]))fail();
    } else if(line.stock==='accessory'){
     const stock=await tx.get(db.doc('accessoryStock/shared'));const all=stock.exists?stock.data().designs:null;
     const matches=Array.isArray(all)?all.filter(d=>d.id===line.sku?.designId):[];if(matches.length!==1)fail();
     const field=line.sku.quantityField;if(!['piercing','earring'].includes(field))fail();
     category=(matches[0].category==='puraplara'?'drop_':'')+(field==='piercing'?'pierce':'earring');
     const variant=['accessory',category,line.sku.designId].map(encodeURIComponent).join('__');
     if(item.category!==category||item.variantId!==variant||item.sku!==variant||item.inventorySource!=='accessory'||
       item.inventoryKey!==`accessory:${encodeURIComponent(line.sku.designId)}|${field}`)fail();
     sku={designId:line.sku.designId,quantityField:field};
    } else fail();
    if(hash(sku)!==hash(line.sku))fail();
    const product=await tx.get(db.doc('products/'+category));if(!product.exists)fail();const p=product.data();
    const price=category==='tshirt'?p.bodyPrices?.[sale.currency]?.[priceBody]:p.prices?.[sale.currency];
    if(!amount(price)||price<=0||item.unitPrice!==price)fail();prices.push({category,product:p});
   }
   if(await verifyDiscounts({tx,principal,sourceId,sale,prices})!==true)fail();
   pricesHash=hash(prices);
  }
  return {commercialHash,pricesHash,originalProof};
 };
}

export function createPosCommercialReader({readPaymentEvidence,...config}) {
 if(typeof readPaymentEvidence!=='function')fail();
 const check=createPosPricingReader(config),{hash}=config;
 return async context=>{
  const {tx,principal,sourceId,sale,action}=context;
  const {commercialHash,pricesHash,originalProof}=await check(context);
  const payment=await readPaymentEvidence({tx,principal,sourceId,sale,action,commercialHash});
  if(payment?.sourceId!==sourceId||payment.sessionId!==sale.sessionId||payment.currency!==sale.currency||
   payment.netSales!==sale.netSales||payment.commercialHash!==commercialHash||payment.verified!==true||!id(payment.evidenceId))fail();
  const paymentEvidenceHash=hash(payment);
  if(action==='cancel'&&originalProof.paymentEvidenceHash!==paymentEvidenceHash)fail();
  return {saleHash:hash(sale),currency:sale.currency,netSales:sale.netSales,inventoryLines:sale.inventoryLines,paymentVerified:true,
   businessProof:{schema:'pos-commercial-v1',sessionId:sale.sessionId,commercialHash,pricesHash,paymentEvidenceHash}};
 };
}

// Used at commit inside the existing all-line inventory transaction. A prepare
// proof is never accepted as a replacement for this fresh read.
export async function verifyPosCommit({reader,hash,tx,principal,op,sale,originalProof}) {
 const proof=await reader({tx,principal,sourceId:op.sourceId,sale,action:op.action,originalProof});
 if(proof?.saleHash!==hash(sale)||proof.currency!==sale.currency||proof.netSales!==sale.netSales||
  hash(proof.inventoryLines)!==hash(sale.inventoryLines)||proof.paymentVerified!==true||
  proof.businessProof?.schema!=='pos-commercial-v1'||proof.businessProof.commercialHash!==hash(commercialSale(sale)))fail();
 return proof.businessProof;
}
