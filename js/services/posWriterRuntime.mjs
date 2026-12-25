import { createStockWriterTransactionService } from "./stockWriterTransactionService.mjs";

const id = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const unknown = () => new Error("会計結果を確認できません。元の会計番号の照会が必要です。");

// Same-origin only. A deployment selects this runtime together with its
// authenticated server and the server-side legacy writer lockout.
export function createPosWriterRuntime({ getUser, locks, storage, request, newId }) {
  if (![getUser, request, newId].every(value => typeof value === "function")) throw unknown();

  const run = async (action, input) => {
    const captured = structuredClone(input);
    const user = getUser();
    if (!id(user?.uid) || typeof user.getIdToken !== "function") throw unknown();
    const transactionId = captured?.transactionId;
    if (!id(transactionId)) throw unknown();
    const post = async (operation, body) => {
      if (getUser() !== user) throw unknown();
      const token = await user.getIdToken();
      if (getUser() !== user || typeof token !== "string" || !token) throw unknown();
      const response = await request(`/api/pos/writer/${operation}`, {
        method: "POST", redirect: "error", cache: "no-store", credentials: "same-origin",
        headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (getUser() !== user || !response.ok) throw unknown();
      const result = await response.json();
      // Body decoding can outlive the authenticated session. Do not let a late
      // receipt clear the previous user's durable pending operation.
      if (getUser() !== user) throw unknown();
      return result;
    };

    const candidate = createStockWriterTransactionService({
      locks, storage, newId, key: `pos-writer-v1:${user.uid}`,
      resolve: async projection => {
        // Treat the cart, manual discounts and payment references as requested
        // input. The server must reprice and corroborate paid Stripe references.
        const { createdByEmail, voidedByEmail, ...native } = captured;
        if(action==='pos'&&native.items&&['manual','cash','external_terminal'].includes(native.paymentMethod??'manual')){
          const review={...projection,native,receiptReview:true};
          const r=await post('prepare',review);
          if(r.status!=='confirm-receipt'||r.sourceId!==transactionId||r.sessionId!==captured.sessionId||
            r.method!==(native.paymentMethod??'manual')||!Number.isFinite(r.netSales)||!r.binding||
            !globalThis.confirm(`会計 ${transactionId}（${r.method}）\n${r.netSales} ${r.currency} の受領を確認しましたか？`))throw unknown();
          if((await post('prepare',{...review,received:r.binding})).status!=='received')throw unknown();
        }
        return post("prepare", { ...projection, native });
      },
      transport: async (operation, { lookupOnly }) => {
        const result = await post(lookupOnly ? "lookup" : "commit", operation);
        if (result?.status === "committed") {
          const sale = result.sale;
          if (sale?.transactionId !== operation.sourceId ||
            sale.status !== (operation.action === "pos" ? "completed" : "voided") ||
            (operation.action === "pos" && (!Number.isFinite(sale.netSales) || sale.netSales < 0 ||
              typeof sale.currency !== "string" || !/^[A-Z]{3}$/.test(sale.currency)))) throw unknown();
        }
        return result;
      }
    });
    const response = await (action === "pos" ? candidate.commitQuickSale(captured) : candidate.voidSaleTransaction(captured));
    if (getUser() !== user) throw unknown();
    const receipt = response.status === "existing-operation" && response.sourceId === transactionId &&
      response.action === action ? response.result : response;
    if (receipt.status !== "committed") throw unknown();
    return receipt.sale;
  };
  return Object.freeze({
    commitQuickSale: input => run("pos", input),
    voidSaleTransaction: input => run("cancel", input)
  });
}
