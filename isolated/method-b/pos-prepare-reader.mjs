const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)&&!['__proto__','prototype','constructor'].includes(x);
const fail=()=>{throw Error('pos-prepare-unavailable');};
const paths={tshirt:'tshirtStock/master',accessory:'accessoryStock/shared'};

// Reads a server-staged native sale; never stages a browser's price/SKU/payment.
// readCommercialProof must resolve the existing price, exact SKU and payment
// evidence in this same transaction. No guessed mapping or default proof.
export function createPosPreparationReader({db,projectId,inventory,pendingStatus,authorizeSession,readCommercialProof}) {
 if(db?.projectId!==projectId||!id(pendingStatus)||['completed','voided','cancelled','canceled'].includes(pendingStatus)||!['doc','runTransaction'].every(k=>typeof db?.[k]==='function')||
  !['hash','revision','target','normalize','assertReservationAuthority'].every(k=>typeof inventory?.[k]==='function')||
  ![authorizeSession,readCommercialProof].every(f=>typeof f==='function'))fail();
 const {hash}=inventory;
 return async(principal,request)=>{
  const p=structuredClone(principal),r=structuredClone(request);
  if(!id(p?.uid)||!id(r?.transactionId)||!['pos','cancel'].includes(r.action))fail();
  return db.runTransaction(async tx=>{
   const sale=await tx.get(db.doc('salesTransactions/'+r.transactionId));if(!sale.exists)fail();const row=sale.data();
   if(!id(row.sessionId)||row.status!==(r.action==='pos'?pendingStatus:'completed')||
    !Array.isArray(row.inventoryLines)||!row.inventoryLines.length||row.inventoryLines.length>50)fail();
   const session=await tx.get(db.doc('salesSessions/'+row.sessionId));
   if(!session.exists||session.data().status!=='open'||await authorizeSession(p,row.sessionId,session.data(),tx)!==true)fail();
   // All amounts/discounts/currency and paid proof are server resolved, not
   // inferred from status=completed or a browser-supplied payment method.
   const proof=await readCommercialProof({tx,principal:p,sourceId:r.transactionId,sale:row,action:r.action});
   if(proof?.saleHash!==hash(row)||proof.currency!==row.currency||proof.netSales!==row.netSales||
    !Number.isFinite(proof.netSales)||proof.netSales<0||!/^[A-Z]{3}$/.test(proof.currency??'')||
    hash(proof.inventoryLines)!==hash(row.inventoryLines)||proof.paymentVerified!==true)fail();
   const stocks=[...new Set(row.inventoryLines.map(l=>l.stock))].sort();
   if(stocks.some(s=>!Object.hasOwn(paths,s)))fail();
   const snaps=await tx.getAll(...stocks.flatMap(s=>[db.doc(paths[s]),db.doc('inventoryReservationAuthorities/'+s)]));
   const expected={},states={};stocks.forEach((s,n)=>{
    if(!snaps[2*n].exists)fail();const data=snaps[2*n].data();
    inventory.assertReservationAuthority(snaps[2*n+1],data.inventoryReservations,paths[s]);
    expected[s]=inventory.revision(data);states[s]=data;
   });
   const lines=row.inventoryLines.map(line=>{
    const n=inventory.normalize({version:1,operationId:'prepare',...line,expectedRevision:expected[line.stock]});
    const {cell,field}=inventory.target(states[n.stock],n);if((r.action==='pos'&&cell[field]!==n.expectedQuantity)||n.quantity<1)fail();
    return line;
   });
   return {action:r.action,sourceId:r.transactionId,sessionId:row.sessionId,expected,lines:r.action==='pos'?lines:[]};
  },{readOnly:true});
 };
}
