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

test("render expandable trend and product grids and escape product labels", () => {
  const html = salesReportHtml({ currency: "JPY", transactions: [{ items: [
    { category: "Organic", design: "Wave", quantity: 1, unitPrice: 5000 },
    { category: "sticker", label: "<Sea>", quantity: 2, unitPrice: 300 },
    { category: "drop_earring", label: "ドロップイヤリング", quantity: 1, unitPrice: 2000 }
  ] }] });
  assert.equal(html.match(/<details open/g).length, 4);
  assert.match(html, /Tシャツ内訳（Design \/ Body \/ Color \/ Size）/);
  assert.match(html, /ステッカー<\/div>/);
  assert.match(html, /&lt;Sea&gt; <small>2点/);
  assert.match(html, /ドロップタイプイヤリング[\s\S]*未特定/);
  assert.equal(salesReportHtml({ transactions: [] }), "");
});

test("event dates and hours use Hong Kong time and basket counts exclude voids", () => {
  const items = [{ category: "pierce", quantity: 2, netLineTotal: 390 },
    { category: "drop_earring", quantity: 1, unitPrice: 210 }];
  const { trends } = buildSalesAggregation({ country: "香港", transactions: [
    { createdAtMs: Date.parse("2026-12-05T16:00:00Z"), items },
    { createdAtMs: Date.parse("2026-12-05T15:59:59Z"), items },
    { createdAtMs: Date.parse("2026-12-06T16:00:00Z"), items },
    { status: "voided", items },
    { items: [{ category: "sticker", quantity: 1, unitPrice: 39 }] }
  ] });
  assert.deepEqual(trends.days.map(r => r.label), ["2026/12/05", "2026/12/06", "2026/12/07", "日時不明"]);
  assert.deepEqual(trends.hours.map(r => [r.label, r.quantity, r.sales]),
    [["00時台", 6, 1200], ["23時台", 3, 600], ["日時不明", 1, 39]]);
  assert.deepEqual(trends.baskets.map(r => [r.key, r.quantity, r.sales]), [[1, 1, 39], [3, 3, 1800]]);
});

test("each accessory dimension reconciles without mixing in stationery", () => {
  const { accessories } = buildSalesAggregation({transactions:[{items:[
    {category:"pierce", design:"Moon", quantity:3, unitPrice:100},
    {category:"drop_earring", design:"Moon", quantity:2, unitPrice:200},
    {category:"drop_pierce", design:"Wave", quantity:1, unitPrice:200},
    {category:"accessory", label:"アクセサリー", quantity:1, unitPrice:100},
    {category:"sticker", design:"Moon", quantity:9, unitPrice:10}
  ]}]});
  for (const rows of Object.values(accessories)) {
    assert.equal(rows.reduce((sum,r)=>sum+r.sales,0),1000);
    assert.equal(rows.reduce((sum,r)=>sum+r.quantity,0),7);
  }
  assert.equal(accessories.design[0].quantity,5);
  assert.equal(accessories.fitting.find(r=>r.label==="ピアス").quantity,4);
  assert.equal(accessories.type.find(r=>r.label==="ドロップ").quantity,3);
});
