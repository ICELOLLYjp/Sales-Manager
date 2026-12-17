import {createPosWriterEndpoint} from './pos-writer-endpoint.mjs';
import {createPosReceiptSaleReader} from './pos-receipt-sale-reader.mjs';
import {createPosPreparationReader} from './pos-prepare-reader.mjs';

const id = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const reject = status => ({ status, body: { error: "pos-writer-request-denied" } });
const prefix = "/api/pos/writer/";

// Transport-neutral handler for the server. Trusted adapters verify the
// effective cutover, stage a full native sale, and read its durable result.
export function createPosWriterApi({ auth, authorize, prepare, write, readSale, confirmReceipt }) {
  if (typeof auth?.verifyIdToken !== "function" || ![authorize, prepare, write, readSale].every(f => typeof f === "function")) {
    throw new Error("pos-writer-api-unconfigured");
  }
  return async ({ method, path, authorization, contentType, body }) => {
    const route = typeof path === "string" && path.startsWith(prefix) ? path.slice(prefix.length) : "";
    if (method !== "POST" || !["prepare", "commit", "lookup"].includes(route)) return reject(404);
    if (contentType !== "application/json" || typeof body !== "string" || Buffer.byteLength(body) > 32768) return reject(400);
    const limit = typeof authorization === "string" && authorization.length <= 8192;
    const token = limit && /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization)?.[1];
    if (!token) return reject(401);
    let principal;
    try {
      const claims = await auth.verifyIdToken(token, true);
      if (!id(claims?.uid) || claims.email_verified !== true) return reject(403);
      principal = { uid: claims.uid };
    } catch { return reject(401); }
    try {
      const data = JSON.parse(body);
      const sourceId = route === "prepare" ? data?.transactionId : data?.sourceId;
      if (!id(sourceId) || !["pos", "cancel"].includes(data?.action) ||
        (route !== "prepare" && !id(data?.operationId))) return reject(400);
      if (await authorize(principal, route, structuredClone(data)) !== true) return reject(403);
      const stillAuthorized = async () => {
        const current = await auth.verifyIdToken(token, true);
        return current?.uid === principal.uid && current.email_verified === true &&
          await authorize(principal, route, structuredClone(data)) === true;
      };
      if (route === "prepare") {
        if(data.action==='pos'&&confirmReceipt&&data.receiptReview===true){
          const receipt=await confirmReceipt(principal,data);
          return await stillAuthorized()?{status:200,body:receipt}:reject(403);
        }
        if(data.action==='pos'&&confirmReceipt&&data.native?.paymentMethod==='stripe'){
          await confirmReceipt(principal,{...data,stripeStage:true});
        }
        const prepared = await prepare(principal, structuredClone(data));
        return await stillAuthorized() ? {status:200,body:prepared} : reject(403);
      }
      const result = await write(principal, structuredClone(data), { lookupOnly: route === "lookup" });
      if (!await stillAuthorized()) return reject(403);
      if (result?.status === "unknown" && result.operationId === data.operationId) {
        return { status: 200, body: {status: "unknown", operationId: data.operationId} };
      }
      if (result?.status !== "committed" || result.operationId !== data.operationId) return reject(409);
      const sale = await readSale(principal, structuredClone(data), structuredClone(result));
      if (!await stillAuthorized()) return reject(403);
      const expectedStatus = data.action === "pos" ? "completed" : "voided";
      if (sale?.transactionId !== sourceId || sale.status !== expectedStatus) return reject(409);
      return { status: 200, body: {
        status: "committed", operationId: result.operationId, replayed: result.replayed,
        intent: result.intent, revisions: result.revisions,
        sale: {transactionId: sourceId, status: sale.status, netSales: sale.netSales, currency: sale.currency}
      }};
    } catch { return reject(409); }
  };
}

// Explicit composition into the existing HTTP posApi slot. It always uses the
// concrete receipt/sale/lock/session reader; no request selects a DB or reader.
// execute is the existing restore-aware shared writer, not a new direct write.
// prepare/authorizeWriter remain trusted deployment dependencies. No listener,
// Firebase initialization, staged-sale creation or legacy mode switch occurs.
export function createPosWriterFirestoreApi({auth,authorize,prepare,preparation,authorizeWriter,execute,readback,confirmReceipt}) {
  if(preparation!==undefined){if(prepare!==undefined)throw Error('pos-prepare-ambiguous');prepare=createPosPreparationReader(preparation);}
  return createPosWriterApi({auth,authorize,prepare,confirmReceipt,
    write:createPosWriterEndpoint({authorize:authorizeWriter,execute}),
    readSale:createPosReceiptSaleReader(readback)});
}


