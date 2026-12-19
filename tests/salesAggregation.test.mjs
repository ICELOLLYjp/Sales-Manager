import test from "node:test";
import assert from "node:assert/strict";
import { buildSalesAggregation } from "../js/services/salesAggregationService.js";
import { salesReportHtml } from "../js/tshirtSalesAggregationUi.js";

test("separate accessory types, aggregate same designs, exclude voids and preserve net amounts", () => {
  const items = [
    { category: "pierce", label: "Moon", quantity: 2, netLineTotal: 900, grossLineTotal: 1000 },
    { category: "ピアス", variantId: "a", quantity: 1, unitPrice: 500 },
    { category: "earring", label: "Moon", quantity: 1, unitPrice: 600 },
    { category: "pierce", label: "Star", quantity: 1, netLineTotal: 0, unitPrice: 800 }
  ];
  const report = buildSalesAggregation({
    transactions: [{ items }, { status: "voided", items }],
    variantsById: new Map([["a", { design: "Moon" }]])
  });
  assert.deepEqual(report.productsByCategory.get("pierce").map(r => [r.label, r.quantity, r.sales]),
    [["Moon", 3, 1400], ["Star", 1, 0]]);
  assert.equal(report.productsByCategory.get("earring")[0].sales, 600);
});

test("Quick allocations split a discounted line once and retain remaining unknown units", () => {
  const options = {
    transactions: [{ transactionId: "sale", items: [
      { category: "pierce", label: "ピアス", quantity: 3, netLineTotal: 1000 }
    ] }],
    inventoryCount: {
      opening: { items: [{ variantId: "a", label: "Moon" }] },
      quickAllocations: [
        { allocationKey: "sale:0:0", variantId: "a", category: "pierce" },
        { allocationKey: "sale:0:1", variantId: "b", variantSnapshot: { label: "Sun" } }
      ]
    }
  };
  const rows = buildSalesAggregation(options).productsByCategory.get("pierce");
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.label, r.sales])), { Moon: 333, Sun: 334, 未特定: 333 });
  assert.equal(rows.reduce((sum, r) => sum + r.quantity, 0), 3);
});

test("render one expandable breakdown per sold category and escape product labels", () => {
  const html = salesReportHtml({ currency: "JPY", transactions: [{ items: [
    { category: "Organic", design: "Wave", quantity: 1, unitPrice: 5000 },
    { category: "sticker", label: "<Sea>", quantity: 2, unitPrice: 300 },
    { category: "drop_earring", label: "ドロップイヤリング", quantity: 1, unitPrice: 2000 }
  ] }] });
  assert.equal(html.match(/<details open/g).length, 3);
  assert.match(html, /Tシャツ内訳（Design \/ Body \/ Color \/ Size）/);
  assert.match(html, /ステッカー内訳/);
  assert.match(html, /&lt;Sea&gt; <small>2点/);
  assert.match(html, /ドロップタイプイヤリング内訳[\s\S]*未特定/);
  assert.equal(salesReportHtml({ transactions: [] }), "");
});
