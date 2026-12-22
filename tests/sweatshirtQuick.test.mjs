import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { SWEATSHIRT_QUICK, sweatshirtQuickPrice } from "../js/data/sweatshirtQuick.js";
import { buildSalesAggregation } from "../js/services/salesAggregationService.js";
import { salesReportHtml } from "../js/tshirtSalesAggregationUi.js";
const source = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const app = source("js/app.js");
function slice(start, end, code = app) {
  const a = code.indexOf(start);
  const b = code.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return code.slice(a, b);
}
function fixture(currency = "TWD") {
  const context = createContext({
    SWEATSHIRT_QUICK, sweatshirtQuickPrice, posCurrency: currency,
    posCart: new Map(), posOrderDiscount: 0, posPriceBook: { pierce: { TWD: 480 }, sweatshirt: { TWD: 1, SGD: 1 } },
    posSetOfferBook: { sweatshirt: { TWD: [{ quantity: 2, price: 1 }] } },
    posTshirtBodyPriceBook: { Vintage: { TWD: 1300 }, Organic: { TWD: 1400 } },
    posTshirtBodySetOfferBook: {},
    posTshirtMixMatchDiscountBook: { TWD: [{ quantity: 2, discount: 200 }] },
    invalidatePendingCheckout() {}
  });
  runInContext(slice("const POS_CATEGORY_ORDER", "let posCurrency") + "\n" +
    slice("function posPrice(", "function changePosQuantity("), context);
  return context;
}
test("Taiwan Quick only, fixed price is isolated from shared pricing", () => {
  for (const currency of ["TWD", "JPY", "SGD", "HKD", "THB", "KRW", "USD", ""]) {
    const c = fixture(currency);
    assert.equal(c.quickPosItems().some(row => row.category === "sweatshirt"), currency === "TWD");
    assert.equal(c.posPrice("sweatshirt"), currency === "TWD" ? 2000 : 0);
    assert.equal(c.addQuickItem("sweatshirt"), currency === "TWD");
    assert.equal(c.posCart.size, currency === "TWD" ? 1 : 0);
    assert.equal(c.posPriceBook.sweatshirt.TWD, 1);
  }
});
test("one and two sweatshirts use fixed price, no SKU and no set discount", () => {
  const c = fixture();
  c.addQuickItem("sweatshirt");
  assert.equal(c.posCartTotals().total, 2000);
  c.addQuickItem("sweatshirt");
  let totals = c.posCartTotals();
  assert.equal(totals.quantity, 2);
  assert.equal(totals.total, 4000);
  assert.equal(totals.setDiscount, 0);
  const item = c.posCart.get("sweatshirt");
  assert.equal(item.label, "Organic Cotton Sweatshirt");
  assert.equal(item.trackingMode, "quick");
  assert.equal(item.tshirtBodyKey, "");
  assert.equal(item.variantId, undefined);
});
test("mixed T-shirt bundle excludes sweatshirt; manual cart discount remains available", () => {
  const c = fixture();
  c.addQuickItem("tshirt", "Vintage");
  c.addQuickItem("sweatshirt");
  assert.equal(c.posCartTotals().setDiscount, 0);
  c.addQuickItem("tshirt", "Organic");
  const totals = c.posCartTotals();
  assert.equal(totals.subtotal, 4700);
  assert.equal(totals.setDiscount, 200);
  assert.equal(totals.total, 4500);
  assert.equal(totals.lines.get("sweatshirt").setDiscount, 0);
  c.posOrderDiscount = 100;
  assert.equal(c.posCartTotals().total, 4400);
});
test("report keeps sweatshirt separate, nets discounts and excludes voids", () => {
  const items = [{ category: "sweatshirt", label: SWEATSHIRT_QUICK.label, quantity: 2, netLineTotal: 3900 },
    { category: "tshirt", tshirtBodyKey: "Organic", quantity: 1, unitPrice: 1400 }];
  const options = { currency: "TWD", transactions: [{ items }, { status: "voided", items }] };
  const report = buildSalesAggregation(options);
  assert.equal(report.tshirt.quantity, 1);
  assert.deepEqual(report.categories.find(row => row.category === "sweatshirt"),
    { category: "sweatshirt", label: "スウェット", quantity: 2, sales: 3900 });
  assert.equal(report.productsByCategory.get("sweatshirt")[0].label, SWEATSHIRT_QUICK.label);
  assert.match(salesReportHtml(options), /スウェット <small>2点/);
});
test("shared price master, product templates and tracked event categories exclude sweatshirt", () => {
  for (const file of ["js/services/priceBookService.js", "js/data/categoryTemplates.js",
    "js/services/eventCloseService.js", "js/services/eventDailyCloseService.js",
    "js/services/unidentifiedQuickService.js", "js/services/eventLateSkuResolutionService.js"]) {
    assert.doesNotMatch(source(file), /sweatshirt/i, file);
  }
  const c = fixture();
  assert.equal(runInContext('POS_CATEGORY_ORDER.includes("sweatshirt")', c), false);
});
