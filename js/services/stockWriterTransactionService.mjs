import {createLockedPosClient} from '../../isolated/method-b/locked-pos-client.mjs';

const isId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const isRecord = value => value && Object.getPrototypeOf(value) === Object.prototype;

// The caller selects this candidate explicitly. It owns no Firebase writer,
// URL or production policy. Resolve returns the authenticated server's current
// projection of a complete staged sale or a previously committed sale.
export function createStockWriterTransactionService({resolve, transport, ...clientOptions}) {
  if (typeof resolve !== 'function' || typeof transport !== 'function') {
    throw new Error('stock-writer-connection-required');
  }
  const client = createLockedPosClient({...clientOptions, transport});
  const execute = (action, input) => {
    const transactionId = input?.transactionId;
    const sessionId = input?.sessionId;
    return client.submitPrepared(async () => {
      if (!isId(transactionId) || (action === 'pos' && !isId(sessionId))) {
        throw new Error('trusted-sale-id-required');
      }
      // Browser amounts, emails, provider flags and stock values are not
      // authority. The server resolves them against the staged sale.
      const projection = await resolve({action, transactionId, ...(action === 'pos' && {sessionId})});
      const {sourceId, expected, lines} = projection ?? {};
      if (sourceId !== transactionId || projection.action !== action ||
        (action === 'pos' && projection.sessionId !== sessionId) ||
        !isRecord(expected) || !Object.keys(expected).length ||
        !Object.entries(expected).every(([stock, revision]) =>
          ['tshirt', 'accessory'].includes(stock) && Number.isSafeInteger(revision) && revision >= 0) ||
        !Array.isArray(lines) || (action === 'pos' ? !lines.length : lines.length !== 0)) {
        throw new Error('trusted-stock-projection-mismatch');
      }
      return {action, sourceId, expected: structuredClone(expected), lines: structuredClone(lines)};
    });
  };
  return Object.freeze({
    commitQuickSale: input => execute('pos', input),
    voidSaleTransaction: input => execute('cancel', input),
    lookup: client.lookup,
    pending: client.pending
  });
}
