import { buildSalesAggregation } from "./services/salesAggregationService.js?v=sales-breakdown-1";

const REPORT_ID = "normalizedTshirtSalesAggregation";

function text(value) {
  return String(value ?? "").trim();
}

function esc(value) {
  return text(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function money(value, currency) {
  const amount = Number(value || 0);
  try {
    return new Intl.NumberFormat("ja-JP", {
      style: "currency",
      currency: text(currency || "JPY"),
      maximumFractionDigits: 2
    }).format(amount);
  } catch {
    return `${amount.toLocaleString("ja-JP")} ${text(currency)}`;
  }
}

function dimensionCard(title, rows, currency) {
  return `<div class="tsa-dimension"><div class="tsa-dimension-title">${esc(title)}</div>${rows.map(row => `
    <div class="tsa-row"><span>${esc(row.label)} <small>${row.quantity}点</small></span><strong>${esc(money(row.sales, currency))}</strong></div>
  `).join("")}</div>`;
}

export function salesReportHtml(options) {
  const aggregation = buildSalesAggregation(options);
  const { currency } = options;
  if (!aggregation.categories.length) return "";
  return `
    <div id="${REPORT_ID}">
    <div class="tsa-category-list">${aggregation.categories.map(item => `
      <div class="tsa-category-row"><span>${esc(item.label)} <small>${item.quantity}点</small></span><strong>${esc(money(item.sales, currency))}</strong></div>
    `).join("")}</div>
    ${aggregation.tshirt.sales > 0 || aggregation.tshirt.quantity > 0 ? `
      <details open class="tsa-details">
        <summary>Tシャツ内訳（Design / Body / Color / Size）</summary>
        <div class="tsa-note">カテゴリはTシャツに統一し、4項目を独立して集計しています。Quick販売で不明な項目は0に変換せず「未特定」と表示します。</div>
        <div class="tsa-grid">
          ${dimensionCard("Design", aggregation.tshirt.dimensions.design, currency)}
          ${dimensionCard("Body", aggregation.tshirt.dimensions.body, currency)}
          ${dimensionCard("Color", aggregation.tshirt.dimensions.color, currency)}
          ${dimensionCard("Size", aggregation.tshirt.dimensions.size, currency)}
        </div>
      </details>` : ""}
    ${aggregation.categories.filter(item => item.category !== "tshirt").map(item => `
      <details open class="tsa-details">
        <summary>${esc(item.label)}内訳</summary>
        ${dimensionCard("デザイン・商品別", aggregation.productsByCategory.get(item.category), currency)}
      </details>`).join("")}
    </div>
  `;
}

function installStyles() {
  if (document.querySelector("#tshirtSalesAggregationStyles")) return;
  const style = document.createElement("style");
  style.id = "tshirtSalesAggregationStyles";
  style.textContent = `
    .tsa-category-list{display:grid}.tsa-category-row,.tsa-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;padding:10px 0;border-bottom:1px solid #ecece7}.tsa-category-row small,.tsa-row small{color:#777;font-weight:400}.tsa-details{margin-top:10px}.tsa-details>summary{cursor:pointer;padding:9px 0;font-size:13px;font-weight:900}.tsa-note{margin-bottom:8px;color:#777;font-size:10px;line-height:1.5}.tsa-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px}.tsa-dimension{min-width:0;padding:10px;border:1px solid #ecece7;border-radius:12px;background:#fafaf8}.tsa-dimension-title{margin-bottom:5px;font-size:12px;font-weight:900}.tsa-row{padding:5px 0;font-size:11px}.tsa-row span{min-width:0;overflow-wrap:anywhere}.tsa-row strong{white-space:nowrap}
  `;
  document.head.appendChild(style);
}

if (typeof document !== "undefined") installStyles();
