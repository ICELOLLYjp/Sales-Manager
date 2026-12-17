import {commercialSale} from './pos-commercial-reader.mjs';
const id = x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(x) &&
  !['__proto__', 'prototype', 'constructor'].includes(x);
const fail = () => { throw new Error('pos-sale-receipt-unavailable'); };

// Internal readback after the API's operation-specific authorization and the
// writer's receipt/restore checks. This does not grant access or stage a sale.
// Read receipt, native sale, lock and session in ONE read-only snapshot: a
// successful transport response alone must never become a native UI receipt.
export function createPosReceiptSaleReader({db, projectId, actorUid, hash, isTimestamp,requireCommercialProof=false,requireNativePayment=false}) {
  if(requireNativePayment&&!requireCommercialProof)fail();
  if (!projectId || db?.projectId !== projectId || !id(actorUid) ||
      ![db?.doc, db?.runTransaction, hash, isTimestamp].every(f => typeof f === 'function')) fail();
  return async (principal, input, response) => {
    const op = structuredClone(input), result = structuredClone(response);
    if (!id(principal?.uid) || !id(op?.sourceId) || !id(op.operationId) ||
        !['pos', 'cancel'].includes(op.action) || typeof result?.replayed !== 'boolean' ||
        result.status !== 'committed' || result.operationId !== op.operationId || result.intent !== hash(op)) fail();
    const {replayed, ...committed} = result;
    return db.runTransaction(async tx => {
      const [receipt, sale, lock] = await tx.getAll(
        db.doc(`inventoryWriteReceipts/${op.operationId}`),
        db.doc(`salesTransactions/${op.sourceId}`),
        db.doc(`transactionLocks/operations-${op.action}-${op.sourceId}`));
      if (![receipt, sale, lock].every(s => s.exists)) fail();
      const r = receipt.data(), row = sale.data(), l = lock.data(), intent = hash(op);
      if(requireCommercialProof && (r.businessProof?.schema!=='pos-commercial-v1'||r.businessProof.commercialHash!==hash(commercialSale(row))))fail();
      if(requireNativePayment){
        // The original receiving staff member may differ from the cancellation
        // operator. Rebuild the committed evidence, not a new confirmation.
        const common={sourceId:op.sourceId,sessionId:row.sessionId,currency:row.currency,
          netSales:row.netSales,commercialHash:r.businessProof.commercialHash};
        let evidenceId;
        if(row.paymentMethod==='stripe'){
          evidenceId=row.providerPaymentIntentId;
          if(row.posReceived!==undefined||row.providerPaymentStatus!=='paid'||
             typeof evidenceId!=='string'||!/^pi_[A-Za-z0-9]+$/.test(evidenceId))fail();
        }else{
          const {receivedAt,...receipt}=row.posReceived??{};
          if(row.paymentProvider||row.providerPaymentIntentId||row.providerCheckoutSessionId||
             !['cash','external_terminal','manual'].includes(row.paymentMethod)||!isTimestamp(receivedAt)||
             !id(receipt.uid)||hash(receipt)!==hash({...common,uid:receipt.uid,method:row.paymentMethod}))fail();
          evidenceId=hash(receipt);
        }
        if(hash({...common,verified:true,evidenceId})!==r.businessProof.paymentEvidenceHash)fail();
      }
      if (r.schema !== 'operations-server-v1' || r.actorUid !== actorUid ||
          !isTimestamp(r.createdAt) || r.intent !== intent || hash(r.operation) !== intent ||
          r.resultHash !== hash(r.result) || hash(r.result) !== hash(committed) ||
          l.operationId !== op.operationId || l.intent !== intent ||
          row.status !== (op.action === 'pos' ? 'completed' : 'voided') ||
          row[op.action === 'pos' ? 'inventoryOperationId' : 'inventoryCancelOperationId'] !== op.operationId ||
          !id(row.sessionId) || r.businessProof?.sessionId !== row.sessionId ||
          (op.action === 'pos' && hash(row.inventoryLines) !== hash(op.lines)) ||
          !Number.isFinite(row.netSales) || row.netSales < 0 ||
          typeof row.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency)) fail();
      const session = await tx.get(db.doc(`salesSessions/${row.sessionId}`));
      if (!session.exists) fail();
      // Other later operations may change the session's last-operation stamp.
      // Do not require it to equal this historical receipt during lookup.
      return {transactionId:op.sourceId, status:row.status, netSales:row.netSales, currency:row.currency};
    }, {readOnly:true});
  };
}

