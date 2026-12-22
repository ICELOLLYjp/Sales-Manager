// Temporary Taiwan event POS only. Do not add this to the shared product/price master.
export const SWEATSHIRT_QUICK = Object.freeze({
  key: "sweatshirt",
  category: "sweatshirt",
  label: "Organic Cotton Sweatshirt",
  bodyId: ""
});

export function sweatshirtQuickPrice(currency) {
  return currency === "TWD" ? 2000 : 0;
}
