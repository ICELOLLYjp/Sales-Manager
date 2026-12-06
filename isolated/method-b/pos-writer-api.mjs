const id = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const reject = status => ({ status, body: { error: "pos-writer-request-denied" } });
const prefix = "/api/pos/writer/";

// Transport-neutral handler for the server. Trusted adapters verify the
// effective cutover, stage a full native sale, and read its durable result.
export function createPosWriterApi({ auth, authorize, prepare, write, readSale }) {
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
      if (route === "prepare") return { status: 200, body: await prepare(principal, data) };
      const result = await write(principal, data, { lookupOnly: route === "lookup" });
      if (result?.status === "unknown" && result.operationId === data.operationId) {
        return { status: 200, body: {status: "unknown", operationId: data.operationId} };
      }
      if (result?.status !== "committed" || result.operationId !== data.operationId) return reject(409);
      const sale = await readSale(principal, data, result);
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
