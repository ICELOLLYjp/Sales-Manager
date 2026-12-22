import { eventTimeZone } from "../utils/sessionEventPeriod.js?v=event-trends-1";

const CATEGORY_LABELS = {
  tshirt: "Tシャツ",
  pierce: "ピアス",
  earring: "イヤリング",
  drop_pierce: "ドロップタイプピアス",
  drop_earring: "ドロップタイプイヤリング",
  sticker: "ステッカー",
  postcard: "ポストカード",
  art_print: "アートプリント",
  sweatshirt: "スウェット",
  accessory: "アクセサリー",
  other: "その他"
};

const TSHIRT_CATEGORY_KEYS = new Set([
  "tshirt",
  "tshirts",
  "vintage",
  "organic",
  "mij",
  "pigmenttshirt",
  "organiccottontshirt",
  "madeinjapantshirt"
]);

const TSHIRT_BODY_LABELS = {
  Vintage: "Pigment T Shirt",
  Organic: "Organic Cotton T Shirt",
  MIJ: "Made in Japan T Shirt"
};

function text(value) {
  return String(value ?? "").trim();
}

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function normalizedKey(value) {
  return text(value)
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/[^a-z0-9]/g, "");
}

function canonicalCategory(value) {
  const raw = text(value);
  if (!raw) return "";
  if (CATEGORY_LABELS[raw]) return raw;

  const labelMatch = Object.entries(CATEGORY_LABELS)
    .find(([, label]) => label === raw);
  if (labelMatch) return labelMatch[0];

  const key = normalizedKey(raw);
  const aliases = {
    tshirts: "tshirt",
    tshirt: "tshirt",
    pierce: "pierce",
    earring: "earring",
    droppierce: "drop_pierce",
    droptypepierce: "drop_pierce",
    dropearring: "drop_earring",
    droptypeearring: "drop_earring",
    sticker: "sticker",
    postcard: "postcard",
    artprint: "art_print",
    accessory: "accessory",
    accessories: "accessory",
    other: "other",
    unclassified: "other",
    unknown: "other",
    misc: "other"
  };

  return aliases[key] || "";
}

function decodeParts(value, prefix, count) {
  const raw = text(value);
  if (!raw.startsWith(prefix)) return null;
  try {
    const parts = raw.slice(prefix.length).split(prefix === "tshirt__" ? "__" : "|").map(decodeURIComponent);
    if (parts.length !== count) return null;
    return parts;
  } catch {
    return null;
  }
}

function tshirtIds(item, variant) {
  const fromVariantId = decodeParts(item?.variantId || variant?.variantId || variant?.id, "tshirt__", 4);
  const fromInventoryKey = decodeParts(item?.inventoryKey || variant?.inventoryKey, "tshirt:", 4);
  const parts = fromVariantId || fromInventoryKey || [];
  return {
    bodyId: text(item?.bodyId || variant?.bodyId || parts[0]),
    designId: text(item?.designId || variant?.designId || parts[1]),
    colorId: text(item?.colorId || variant?.colorId || parts[2]),
    sizeId: text(item?.sizeId || variant?.sizeId || parts[3])
  };
}

function canonicalTshirtBody(value) {
  const raw = text(value);
  const key = normalizedKey(raw);
  if (!key) return { id: "", label: "" };
  if (key === "vintage" || key.includes("pigment")) return { id: "Vintage", label: TSHIRT_BODY_LABELS.Vintage };
  if (key === "organic" || key.includes("organic")) return { id: "Organic", label: TSHIRT_BODY_LABELS.Organic };
  if (key === "mij" || key.includes("madeinjapan") || key === "japan") return { id: "MIJ", label: TSHIRT_BODY_LABELS.MIJ };
  return { id: raw, label: raw };
}

function isTshirtItem(item, variant) {
  const itemCategoryKey = normalizedKey(item?.category);
  const variantCategoryKey = normalizedKey(variant?.category || variant?.productId);
  return TSHIRT_CATEGORY_KEYS.has(itemCategoryKey) ||
    TSHIRT_CATEGORY_KEYS.has(variantCategoryKey) ||
    text(item?.inventorySource || variant?.inventorySource) === "tshirt" ||
    text(item?.variantId || variant?.variantId || variant?.id).startsWith("tshirt__") ||
    text(item?.inventoryKey || variant?.inventoryKey).startsWith("tshirt:") ||
    Boolean(text(item?.tshirtBodyKey));
}

export function normalizeSalesCategory(item, variant = {}) {
  if (isTshirtItem(item, variant)) return "tshirt";

  const itemCategory = canonicalCategory(item?.category);
  if (itemCategory) return itemCategory;

  const variantCategory = canonicalCategory(variant?.category || variant?.productId);
  if (variantCategory) return variantCategory;

  return "other";
}

function lineSales(item) {
  if (item?.netLineTotal !== null && item?.netLineTotal !== undefined) return number(item.netLineTotal);
  if (item?.grossLineTotal !== null && item?.grossLineTotal !== undefined) return number(item.grossLineTotal);
  return number(item?.unitPrice) * number(item?.quantity);
}

function dimensionValue({ item, variant, dimension, ids }) {
  if (dimension === "body") {
    const explicitBody = text(
      item?.body || variant?.body || item?.tshirtBodyKey || ids.bodyId
    );
    if (explicitBody) {
      const body = canonicalTshirtBody(explicitBody);
      return {
        key: body.id || "unknown",
        label: body.label || "未特定"
      };
    }

    const inferredBody = canonicalTshirtBody(item?.label || item?.category);
    if (["Vintage", "Organic", "MIJ"].includes(inferredBody.id)) {
      return {
        key: inferredBody.id,
        label: inferredBody.label
      };
    }
    return {
      key: "unknown",
      label: "未特定"
    };
  }

  const idField = `${dimension}Id`;
  let label = text(item?.[dimension] || variant?.[dimension]);
  const id = text(item?.[idField] || variant?.[idField] || ids[idField]);
  if (!label && dimension === "design" && text(item?.variantId) && text(item?.label)) {
    label = text(item.label);
  }
  return {
    key: id || label || "unknown",
    label: label || id || "未特定"
  };
}

function addDimension(map, value, quantity, sales) {
  const current = map.get(value.key) || {
    key: value.key,
    label: value.label,
    quantity: 0,
    sales: 0
  };
  current.quantity += quantity;
  current.sales += sales;
  map.set(value.key, current);
}

function sortedRows(map) {
  return Array.from(map.values()).sort((a, b) =>
    b.sales - a.sales ||
    b.quantity - a.quantity ||
    a.label.localeCompare(b.label, "ja")
  );
}

function productValue(item, variant) {
  const label = [item?.design, variant?.design, item?.label, variant?.label, variant?.displayName, item?.sku]
    .map(text)
    .find(value => value && !canonicalCategory(value) && !["ドロップピアス", "ドロップイヤリング", "未特定"].includes(value));
  return { key: label || "", label: label || "未特定" };
}

const accessoryTypes = new Map([
  ["pierce", ["ピアス", "スタンダード"]],
  ["earring", ["イヤリング", "スタンダード"]],
  ["drop_pierce", ["ピアス", "ドロップ"]],
  ["drop_earring", ["イヤリング", "ドロップ"]],
  ["accessory", ["未特定", "未特定"]]
]);

function accessoryTrends(categories, products) {
  const design = new Map(), fitting = new Map(), type = new Map();
  const kinds = categories.filter(row => accessoryTypes.has(row.category));
  for (const row of kinds) {
    const [metal, shape] = accessoryTypes.get(row.category);
    addDimension(fitting, { key: metal, label: metal }, row.quantity, row.sales);
    addDimension(type, { key: shape, label: shape }, row.quantity, row.sales);
    for (const product of products.get(row.category).values()) {
      addDimension(design, product, product.quantity, product.sales);
    }
  }
  return { design: sortedRows(design), fitting: sortedRows(fitting), type: sortedRows(type), kinds };
}

export function buildSalesAggregation({ country, transactions, variantsById = new Map(), inventoryCount, currency = "JPY" }) {
  const products = new Map();
  const days = new Map(), hours = new Map(), baskets = new Map();
  const timeZone = eventTimeZone({ country });
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23"
  });
  const opening = new Map((inventoryCount?.opening?.items || []).map(row => [row?.variantId, row]));
  const allocations = new Map((inventoryCount?.quickAllocations || []).map(row => [row?.allocationKey, row]));
  let scale = 100;
  try {
    scale = 10 ** new Intl.NumberFormat("ja-JP", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  } catch { /* Use cents for non-standard currency codes. */ }
  const categoryMap = new Map();
  const dimensionMaps = {
    design: new Map(),
    body: new Map(),
    color: new Map(),
    size: new Map()
  };
  let tshirtExactQuantity = 0;
  let tshirtUnresolvedQuantity = 0;

  (Array.isArray(transactions) ? transactions : [])
    .filter(transaction => transaction?.status !== "voided")
    .forEach(transaction => {
      if (!Array.isArray(transaction?.items) || !transaction.items.length) return;
      let units = 0, amount = 0;
      transaction.items.forEach((item, itemIndex) => {
        const variantId = text(item?.variantId);
        const variant = variantId && variantsById?.get ? (variantsById.get(variantId) || {}) : {};
        const category = normalizeSalesCategory(item, variant);
        const quantity = Math.max(0, number(item?.quantity));
        const sales = lineSales(item);
        units += quantity;
        amount += sales;
        const current = categoryMap.get(category) || {
          category,
          label: CATEGORY_LABELS[category] || CATEGORY_LABELS.other,
          quantity: 0,
          sales: 0
        };
        current.quantity += quantity;
        current.sales += sales;
        categoryMap.set(category, current);

        if (category !== "tshirt") {
          if (!products.has(category)) products.set(category, new Map());
          const rows = products.get(category);
          if (variantId || !allocations.size || !Number.isSafeInteger(quantity) || quantity <= 0) {
            addDimension(rows, productValue(item, { ...variant, ...opening.get(variantId) }), quantity, sales);
            return;
          }

          // Quick assignments identify individual units. Split the discounted line
          // total at currency precision, leaving the final remainder on the last unit.
          let previous = 0;
          for (let unit = 0; unit < quantity; unit++) {
            const key = [transaction.transactionId, itemIndex, unit].join(":");
            const match = allocations.get(key);
            const assigned = match?.variantId && (!match.category || match.category === category)
              ? match.variantSnapshot || opening.get(match.variantId) || variantsById.get(match.variantId)
              : null;
            const cumulative = unit + 1 === quantity ? sales : Math.round(sales * scale * (unit + 1) / quantity) / scale;
            const product = assigned && (!assigned.category || canonicalCategory(assigned.category) === category) ? assigned : item;
            addDimension(rows, productValue(product, {}), 1, cumulative - previous);
            previous = cumulative;
          }
          return;
        }
        const ids = tshirtIds(item, variant);
        ["design", "body", "color", "size"].forEach(dimension => {
          addDimension(
            dimensionMaps[dimension],
            dimensionValue({ item, variant, dimension, ids }),
            quantity,
            sales
          );
        });
        if (variantId) tshirtExactQuantity += quantity;
        else tshirtUnresolvedQuantity += quantity;
      });

      const date = new Date(number(transaction.createdAtMs));
      const parts = date.getTime() > 0
        ? Object.fromEntries(clock.formatToParts(date).map(p => [p.type, p.value]))
        : null;
      const day = parts ? [parts.year, parts.month, parts.day].join("/") : "日時不明";
      const hour = parts ? parts.hour + "時台" : "日時不明";
      addDimension(days, { key: day, label: day }, units, amount);
      addDimension(hours, { key: hour, label: hour }, units, amount);
      addDimension(baskets, { key: units, label: units + "点購入" }, 1, amount);
    });

  const categories = Array.from(categoryMap.values()).sort((a, b) =>
    b.sales - a.sales || b.quantity - a.quantity || a.label.localeCompare(b.label, "ja")
  );
  const tshirtCategory = categoryMap.get("tshirt") || { quantity: 0, sales: 0 };
  return {
    categories,
    trends: {
      timeZone,
      days: Array.from(days.values()).sort((a, b) => a.key.localeCompare(b.key)),
      hours: Array.from(hours.values()).sort((a, b) => a.key.localeCompare(b.key)),
      baskets: Array.from(baskets.values()).sort((a, b) => a.key - b.key)
    },
    accessories: accessoryTrends(categories, products),
    productsByCategory: new Map(Array.from(products, ([key, rows]) => [key, sortedRows(rows)])),
    tshirt: {
      quantity: tshirtCategory.quantity,
      sales: tshirtCategory.sales,
      exactQuantity: tshirtExactQuantity,
      unresolvedQuantity: tshirtUnresolvedQuantity,
      dimensions: {
        design: sortedRows(dimensionMaps.design),
        body: sortedRows(dimensionMaps.body),
        color: sortedRows(dimensionMaps.color),
        size: sortedRows(dimensionMaps.size)
      }
    }
  };
}
