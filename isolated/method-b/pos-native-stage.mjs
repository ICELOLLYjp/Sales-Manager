// Reconstruct an exact-SKU request from the existing sale form. Price, SKU,
// permissions and discounts are checked again by the same reader at commit.
const fail=()=>{throw Error('pos-stage-unavailable');};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const money=x=>Number.isFinite(x)&&x>=0;
export function createNativeStage({db,inventory,pricing,pendingStatus,hash}){
 return async(tx,principal,r,session)=>{
  const n=r.native,method=n?.paymentMethod??'manual';
  if(!id(r.transactionId)||!id(r.sessionId)||n?.transactionId!==r.transactionId||n.sessionId!==r.sessionId||
   !Array.isArray(n.items)||!n.items.length||n.items.length>50||session.status!=='open'||!['manual','cash','external_terminal','stripe'].includes(method)||
   (method!=='stripe'&&(n.paymentProvider||n.providerPaymentIntentId||n.providerCheckoutSessionId||n.providerPaymentStatus)))fail();
  const items=[],inventoryLines=[],seen=new Set();
  const sale={transactionId:r.transactionId,sessionId:r.sessionId,status:pendingStatus,createdByUid:principal.uid,
   currency:session.currency,paymentMethod:method,paymentProvider:method==='stripe'?'stripe':'',items,inventoryLines,
   grossSales:0,setDiscount:0,lineDiscount:0,orderDiscount:n.orderDiscount??0};
  for(const raw of n.items){
   const {category,quantity,unitPrice,variantId,inventoryKey}=raw;
   if(!id(variantId)||!Number.isSafeInteger(quantity)||quantity<1||!money(unitPrice)||typeof inventoryKey!=='string')fail();
   const stock=category==='tshirt'?'tshirt':'accessory';
   if(!inventoryKey.startsWith(stock+':'))fail();
   const parts=inventoryKey.slice(stock.length+1).split('|').map(decodeURIComponent);
   const fields=stock==='tshirt'?['bodyId','designId','colorId','sizeId']:['designId','quantityField'];
   if(parts.length!==fields.length||parts.some(v=>!v))fail();
   const sku=Object.fromEntries(fields.map((k,i)=>[k,parts[i]]));
   const key=hash({stock,sku});if(seen.has(key))fail();seen.add(key);
   const path=stock==='tshirt'?'tshirtStock/master':'accessoryStock/shared';
   const [snapshot,authority]=await tx.getAll(db.doc(path),db.doc('inventoryReservationAuthorities/'+stock));
   if(!snapshot.exists)fail();const data=snapshot.data();
   inventory.assertReservationAuthority(authority,data.inventoryReservations,path);
   const line={stock,sku,quantity,expectedQuantity:0};
   const op=inventory.normalize({...line,version:1,operationId:'prepare',expectedRevision:inventory.revision(data)});
   const {cell,field}=inventory.target(data,op);line.expectedQuantity=cell[field];
   if(!Number.isSafeInteger(line.expectedQuantity)||line.expectedQuantity<quantity)fail();
   inventoryLines.push(line);
   const setDiscount=raw.setDiscount??0,manualDiscount=raw.manualDiscount??0,grossLineTotal=quantity*unitPrice;
   const lineDiscountBeforeOrder=setDiscount+manualDiscount,netBeforeOrder=grossLineTotal-lineDiscountBeforeOrder;
   if(![setDiscount,manualDiscount,netBeforeOrder].every(money))fail();
   items.push({lineId:raw.lineId||'line_'+(items.length+1),category,label:String(raw.label||category),detail:String(raw.detail||''),
    variantId,inventorySource:stock,inventoryKey,trackingMode:'sku',sku:raw.sku||variantId,...sku,quantity,unitPrice,
    setOffer:{quantity:raw.setOffer?.quantity??0,price:raw.setOffer?.price??0},setDiscount,manualDiscount,
    grossLineTotal,lineDiscountBeforeOrder,netBeforeOrder});
   sale.grossSales+=grossLineTotal;sale.setDiscount+=setDiscount;sale.lineDiscount+=manualDiscount;
  }
  const before=items.reduce((a,i)=>a+i.netBeforeOrder,0);
  if(!money(sale.orderDiscount)||sale.orderDiscount>before)fail();
  const last=items.findLast(i=>i.netBeforeOrder>0);let allocated=0;
  for(const i of items){
   const share=i===last?sale.orderDiscount-allocated:i.netBeforeOrder?sale.orderDiscount*(i.netBeforeOrder/before):0;
   const a=Math.min(i.netBeforeOrder,Math.max(0,share));allocated+=a;
   i.orderDiscountAllocated=a;i.totalLineDiscount=i.lineDiscountBeforeOrder+a;i.netLineTotal=i.netBeforeOrder-a;
  }
  sale.discount=sale.setDiscount+sale.lineDiscount+sale.orderDiscount;sale.netSales=before-sale.orderDiscount;
  const fx=sale.currency==='JPY'?1:Number(session.fxRateToJPY);
  sale.fxRateToJPY=money(fx)&&fx>0?fx:null;
  for(const k of ['grossSales','setDiscount','lineDiscount','orderDiscount','discount','netSales'])sale[k+'JPY']=sale.fxRateToJPY?sale[k]*fx:null;
  await pricing({tx,principal,sourceId:r.transactionId,sale,action:'pos'});
  return sale;
 };
}
