import { buildSalesAggregation } from "./services/salesAggregationService.js?v=accessory-report-1";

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

const accessoryColumns = [
  ["pierce", "ピアス"],
  ["earring", "イヤリング"],
  ["drop_pierce", "ドロップピアス"],
  ["drop_earring", "ドロップイヤリング"]
];

function dimensionCard(title, rows, currency, unit = "点") {
  if (!rows.length) {
    return `<div class="tsa-dimension"><div class="tsa-dimension-title">${esc(title)}</div><div class="tsa-note">販売なし</div></div>`;
  }
  const peak = rows.reduce((max, row) => Math.max(max, row.quantity), 1);
  return `<div class="tsa-dimension"><div class="tsa-dimension-title">${esc(title)}</div>${rows.map(row => `
    <div class="tsa-row" style="--bar:${100 * row.quantity / peak}%"><span>${esc(row.label)} <small>${row.quantity}${unit}</small></span><strong>${esc(money(row.sales, currency))}</strong></div>
  `).join("")}</div>`;
}

export function salesReportHtml(options) {
  const aggregation = buildSalesAggregation(options);
  const { currency } = options;
  if (!aggregation.categories.length) return "";
  const { trends, categories, accessories } = aggregation;
  const byQuantity = [...categories].sort((a, b) => b.quantity - a.quantity);
  const total = categories.reduce((sum, row) => sum + row.quantity, 0);
  const shares = byQuantity.map(row => ({
    ...row, label: row.label + (total ? " " + (100 * row.quantity / total).toFixed(1) + "%" : "")
  }));
  const zone = trends.timeZone ? trends.timeZone.replace("Asia/", "").replaceAll("_", " ") : "端末の時刻";
  const accessoryKeys = new Set(accessories.kinds.map(row => row.category));
  const productCards = categories.filter(row => row.category !== "tshirt" && !accessoryKeys.has(row.category))
    .map(row => dimensionCard(row.label, aggregation.productsByCategory.get(row.category), currency));
  return `
    <div id="${REPORT_ID}">
    <div class="tsa-category-list">${aggregation.categories.map(item => `
      <div class="tsa-category-row"><span>${esc(item.label)} <small>${item.quantity}点</small></span><strong>${esc(money(item.sales, currency))}</strong></div>
    `).join("")}</div>
    <details open class="tsa-details">
      <summary>イベントの販売傾向</summary>
      <div class="tsa-note">日付・時間帯は${esc(zone)}基準です。棒の長さは各欄の最多点数に対する割合です。購入点数別のみ会計件数で比較します。</div>
      <div class="tsa-grid">
        ${dimensionCard("カテゴリ別の点数構成比", shares, currency)}
        ${dimensionCard("日別", trends.days, currency)}
        ${dimensionCard("時間帯別（全日合計）", trends.hours, currency)}
        ${dimensionCard("1会計の購入点数別", trends.baskets, currency, "件")}
      </div>
    </details>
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
    ${accessories.kinds.length ? `
      <details open class="tsa-details" id="accessorySalesBreakdown">
        <summary>アクセサリー内訳（${accessoryColumns.map(([, title]) => title).join(" / ")}）</summary>
        <div class="tsa-note">種類ごとにデザインを売上順で表示します。デザインが分からない商品は「未特定」にまとめています。</div>
        <div class="tsa-grid">
          ${accessoryColumns.map(([key, title]) =>
            dimensionCard(title, aggregation.productsByCategory.get(key) || [], currency)
          ).join("")}
        </div>
        ${accessoryKeys.has("accessory") ? dimensionCard("種類未特定", aggregation.productsByCategory.get("accessory"), currency) : ""}
        <details class="tsa-details">
        <summary>アクセサリー全体の集計（デザイン / 金具 / タイプ / 種類）</summary>
        <div class="tsa-note">同じ名前のデザインは金具やタイプをまとめて集計します。記録のない項目は「未特定」と表示します。</div>
        <div class="tsa-grid">
          ${dimensionCard("デザイン", accessories.design, currency)}
          ${dimensionCard("金具", accessories.fitting, currency)}
          ${dimensionCard("タイプ", accessories.type, currency)}
          ${dimensionCard("種類", accessories.kinds, currency)}
        </div>
        </details>
      </details>` : ""}
    ${productCards.length ? `
      <details open class="tsa-details">
        <summary>カテゴリごとの売れ筋（デザイン・商品別）</summary>
        <div class="tsa-grid">${productCards.join("")}</div>
      </details>` : ""}
    </div>
  `;
}

function installStyles() {
  if (document.querySelector("#tshirtSalesAggregationStyles")) return;
  const style = document.createElement("style");
  style.id = "tshirtSalesAggregationStyles";
  style.textContent = `
    .tsa-category-list{display:grid}.tsa-category-row,.tsa-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;padding:10px 0;border-bottom:1px solid #ecece7}.tsa-category-row small,.tsa-row small{color:#777;font-weight:400}.tsa-details{margin-top:10px}.tsa-details>summary{cursor:pointer;padding:9px 0;font-size:13px;font-weight:900}.tsa-note{margin-bottom:8px;color:#777;font-size:10px;line-height:1.5}.tsa-grid{display:grid;gap:8px}.tsa-dimension{min-width:0;padding:10px;border:1px solid #ecece7;border-radius:12px;background:#fafaf8}.tsa-dimension-title{margin-bottom:5px;font-size:12px;font-weight:900}.tsa-row{padding:6px 0;font-size:11px;font-variant-numeric:tabular-nums;background:linear-gradient(#719e94,#719e94) left bottom/var(--bar) 2px no-repeat}
    .tsa-row small{white-space:nowrap}.tsa-dimension-title{font-weight:700}
    .tsa-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,max(196px,calc((100% - 24px)/4))),1fr))}.tsa-row span{min-width:0;overflow-wrap:anywhere}.tsa-row strong{white-space:nowrap}
  `;
  document.head.appendChild(style);
}

if (typeof document !== "undefined") installStyles();
