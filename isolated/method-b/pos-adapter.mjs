// A trusted server must stage the complete native sale before submission.
// This facade does not enable the legacy browser POS or invent exact SKUs.
export function createPosOperations(client) {
  return Object.freeze({
    commitQuickSale: (saleId, expected, lines) => client.submit({ action: 'pos', sourceId: saleId, expected, lines }),
    voidSaleTransaction: (saleId, expected) => client.submit({ action: 'cancel', sourceId: saleId, expected, lines: [] }),
    pending: client.pending, lookup: client.lookup, retry: client.retry
  });
}
