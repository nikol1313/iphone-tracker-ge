/* Compare page: two phones side by side, specs row by row, and a reasoned pick at the end. */
import { $, api, dayDate, escapeHtml, money, productName, safeUrl, showPage, state, variant } from "./core.js";
import { bestPriceSeries, buyVerdict, inStock, openProductInCatalog, searchSuggestions, storeSlug } from "./catalog.js";
import { attachSuggestions } from "./combobox.js";
import { onLanguageChange, t } from "./i18n.js";

const SIDES = ["a", "b"];
const productById = id => state.products.find(product => product.id === Number(id));
const priceOf = product => Number(product.lowest_price);
const firstNumber = value => {
  const match = /(\d+(?:\.\d+)?)/.exec(String(value ?? ""));
  return match ? Number(match[1]) : null;
};
const storageGb = storage => {
  const match = /^(\d+)\s*(GB|TB)$/i.exec(storage || "");
  return match ? Number(match[1]) * (match[2].toUpperCase() === "TB" ? 1024 : 1) : null;
};
// "Apple A20 Pro" → 20.5, "Apple A18" → 18: newer generation first, Pro a half step up.
const chipScore = chip => {
  const match = /A(\d+)/.exec(chip || "");
  return match ? Number(match[1]) + (/\bPro\b/.test(chip) ? 0.5 : 0) : null;
};
// The main camera plus each "48 MP" / "48MP" lens in the extras.
const rearCameras = specs => specs.main_camera
  ? 1 + ((specs.extra_cameras || "").match(/\d\s*MP/gi) || []).length
  : null;
// Megapixels, not the aperture: "f/1.6, 48 MP" → 48.
const megapixels = camera => firstNumber(/(\d+(?:\.\d+)?)\s*MP/i.exec(camera || "")?.[1]);
const videoFps = video => firstNumber(/(\d+)\s*fps/i.exec(video || "")?.[1]);
const ipRating = rating => firstNumber(/IP(\d+)/i.exec(rating || "")?.[1]);

/*
 * One row of the spec table. score() gives a comparable number (null when unknown);
 * `better` says which way wins; `weight` is how much a win counts toward the pick.
 */
const ROWS = [
  { key: "price", show: d => money(d.product.lowest_price), score: d => (inStock(d.product) ? priceOf(d.product) : null), better: "lower" },
  { key: "chip", show: d => d.specs.chip, score: d => chipScore(d.specs.chip), better: "higher", weight: 3 },
  { key: "ram", show: d => d.specs.ram, score: d => firstNumber(d.specs.ram), better: "higher", weight: 2 },
  { key: "storage", show: d => d.product.storage, score: d => storageGb(d.product.storage), better: "higher", weight: 2 },
  // Bigger isn't better for everyone: no tick in the table, and it only counts for uses that want it.
  { key: "display_size", show: d => d.specs.display_size?.replace(/inches?/i, "″").replace(/\s+″/, "″"), score: d => firstNumber(d.specs.display_size), better: "higher", plain: true },
  { key: "refresh_rate", show: d => d.specs.refresh_rate, score: d => firstNumber(d.specs.refresh_rate), better: "higher", weight: 2 },
  { key: "brightness", show: d => d.specs.brightness, score: d => firstNumber(d.specs.brightness), better: "higher", weight: 1 },
  { key: "rear_cameras", show: d => rearCameras(d.specs)?.toString(), score: d => rearCameras(d.specs), better: "higher", weight: 2 },
  { key: "main_camera", show: d => d.specs.main_camera, score: d => megapixels(d.specs.main_camera), better: "higher", weight: 1 },
  { key: "front_camera", show: d => d.specs.front_camera, score: d => megapixels(d.specs.front_camera), better: "higher", weight: 0.5 },
  { key: "video", show: d => d.specs.video, score: d => videoFps(d.specs.video), better: "higher", weight: 1 },
  { key: "wireless_charging", show: d => d.specs.wireless_charging, score: d => firstNumber(d.specs.wireless_charging), better: "higher", weight: 1 },
  { key: "weight", show: d => d.specs.weight, score: d => firstNumber(d.specs.weight), better: "lower", weight: 0.5 },
  { key: "water_resistance", show: d => d.specs.water_resistance, score: d => ipRating(d.specs.water_resistance), better: "higher", weight: 0.5 },
  { key: "release_year", show: d => d.specs.release_year, score: d => firstNumber(d.specs.release_year), better: "higher", weight: 1 },
];

/*
 * What the phone is for. Each use re-weighs the rows (a row it doesn't name keeps its own
 * weight) and caps how much more, as a share of the cheaper price, a clear step up is worth
 * while the cheaper phone has wins of its own.
 */
const USES = [
  { key: "everyday", weights: {}, maxExtra: 0.25 },
  {
    key: "gaming", maxExtra: 0.35,
    weights: { chip: 4, ram: 3, refresh_rate: 3, storage: 2, display_size: 1.5, rear_cameras: 0, main_camera: 0, front_camera: 0, video: 0, weight: 0, water_resistance: 0 },
  },
  {
    key: "creator", maxExtra: 0.35,
    weights: { video: 3, rear_cameras: 3, storage: 3, main_camera: 2, front_camera: 2, chip: 2, display_size: 1, ram: 1, refresh_rate: 1 },
  },
  { key: "longTerm", maxExtra: 0.3, weights: { release_year: 3, chip: 3, water_resistance: 1 } },
  // Saving money comes first: the cap holds even when the cheaper phone wins no spec.
  { key: "budget", weights: {}, maxExtra: 0.1, priceFirst: true },
];
const weightFor = (row, use) => use.weights[row.key] ?? row.weight ?? 0;

// For each row: 0 or 1 when that side is strictly better, null on a tie or unknown.
function rowWinner(row, details) {
  const [a, b] = details.map(row.score);
  if (a == null || b == null || a === b) return null;
  return (row.better === "higher") === (a > b) ? 0 : 1;
}

/*
 * Every spec where one phone beats the other, for both phones, whether or not it counts
 * for this use: key ones (the use boosts them) first, ones that matter less for it last.
 * Price isn't a spec here: the pick's headline already weighs it.
 */
function edges(details, side, use) {
  return ROWS
    .filter(row => row.key !== "price" && rowWinner(row, details) === side)
    .map(row => ({
      weight: weightFor(row, use),
      key: (use.weights[row.key] ?? 0) >= 3,
      text: t(`why.${row.key}`, { mine: row.show(details[side]), theirs: row.show(details[1 - side]) }),
    }))
    .sort((x, y) => y.weight - x.weight);
}

// The wins that count for this use: what the pick weighs.
const advantages = (details, side, use) => edges(details, side, use).filter(edge => edge.weight > 0);
const total = reasons => reasons.reduce((sum, reason) => sum + reason.weight, 0);
const fullName = product => `${productName(product)} ${variant(product)}`;

/* The pick for a use: specs won by each phone weighed against how much more the pricier one costs. */
function recommend(details, use) {
  const [a, b] = details.map(detail => detail.product);
  if (!inStock(a) || !inStock(b)) {
    const available = inStock(a) ? 0 : inStock(b) ? 1 : null;
    if (available == null) return { side: null, headline: t("pick.neitherInStock") };
    return { side: available, headline: t("pick.onlyInStock", { name: fullName(details[available].product) }) };
  }
  const wins = [advantages(details, 0, use), advantages(details, 1, use)];
  const useFor = t(`use.${use.key}.for`);
  const gap = Math.abs(priceOf(a) - priceOf(b));
  if (gap < 1) {
    const side = total(wins[0]) === total(wins[1]) ? null : total(wins[0]) > total(wins[1]) ? 0 : 1;
    return side == null
      ? { side: null, headline: t(SIDES.some((_, side) => edges(details, side, use).length) ? "pick.equalForUse" : "pick.equal", { use: useFor }) }
      : { side, headline: t("pick.samePriceBetter", { name: fullName(details[side].product), use: useFor }) };
  }
  const cheaper = priceOf(a) < priceOf(b) ? 0 : 1;
  const pricier = 1 - cheaper;
  const share = gap / priceOf(details[cheaper].product);
  const extra = { amount: money(gap), percent: Math.round(share * 100) };
  if (!wins[pricier].length) {
    return {
      side: cheaper,
      headline: t("pick.cheaperNoLoss", { name: fullName(details[cheaper].product), use: useFor, ...extra }),
    };
  }
  // The cheaper phone is no better at anything this use needs: price alone doesn't make it the pick.
  if (!wins[cheaper].length && total(wins[pricier]) >= 3 && !use.priceFirst) {
    return {
      side: pricier,
      headline: t("pick.betterAtAll", { name: fullName(details[pricier].product), use: useFor, ...extra }),
    };
  }
  // Worth paying more only for a clear step up that costs no more extra than this use allows.
  if (total(wins[pricier]) >= total(wins[cheaper]) + 3 && share <= use.maxExtra) {
    return {
      side: pricier,
      headline: t("pick.worthMore", { name: fullName(details[pricier].product), use: useFor, ...extra }),
    };
  }
  return {
    side: cheaper,
    headline: t("pick.bestValue", { name: fullName(details[cheaper].product), use: useFor, ...extra }),
  };
}

/* ---------- picking ---------- */

const pickerIds = () => SIDES.map(side => Number(new URLSearchParams(window.location.search).get(side)) || null)
  .map(id => (productById(id) ? id : null));
const chosenUse = () => USES.find(use => use.key === new URLSearchParams(window.location.search).get("use")) || null;

function saveSelection(ids) {
  const url = new URL(window.location.href);
  SIDES.forEach((side, index) => {
    if (ids[index] == null) url.searchParams.delete(side);
    else url.searchParams.set(side, ids[index]);
  });
  window.history.replaceState(window.history.state, "", url);
}

function saveUse(key) {
  const url = new URL(window.location.href);
  url.searchParams.set("use", key);
  window.history.replaceState(window.history.state, "", url);
}

// The cheapest in-stock variant matching a model (and storage), falling back to any variant.
function defaultVariant(model, storage = null) {
  const candidates = state.products.filter(product => product.model === model && (!storage || product.storage === storage));
  return candidates.filter(inStock).sort((x, y) => priceOf(x) - priceOf(y))[0] || candidates[0] || null;
}

function chips(values, current, attribute) {
  return values.map(value => `
    <button class="chip${value === current ? " selected" : ""}" type="button" ${attribute}="${escapeHtml(value)}" aria-pressed="${value === current}">${escapeHtml(value)}</button>`).join("");
}

// The phone's photo in its slot, or an empty frame waiting for one.
function slotPhoto(product) {
  if (!product) return '<span aria-hidden="true">+</span>';
  return product.image_url
    ? `<img src="${escapeHtml(safeUrl(product.image_url))}" alt="" referrerpolicy="no-referrer">`
    : "<span>iPhone</span>";
}

function priceLine(product) {
  if (!inStock(product)) return escapeHtml(t("card.outOfStock"));
  return escapeHtml(t("compare.lowestToday")).replace("{price}", `<strong>${escapeHtml(money(product.lowest_price, product.currency || "GEL"))}</strong>`)
    + (product.lowest_price_store ? ` · ${escapeHtml(product.lowest_price_store)}` : "");
}

// An empty slot facing a chosen phone offers the phones closest to it in price.
function quickPicks(side) {
  const other = productById(pickerIds()[1 - SIDES.indexOf(side)]);
  if (!other) return "";
  return `
    <p class="pick-label">${escapeHtml(t("compare.rivals", { name: productName(other) }))}</p>
    <div class="chip-row">${rivals(other).map(rival => `
      <button class="chip" type="button" data-pick="${rival.id}">${escapeHtml(productName(rival))}</button>`).join("")}
    </div>`;
}

function renderPicker(side, productId) {
  const product = productById(productId);
  const input = $(`#compare-${side}-search`);
  const options = $(`#compare-${side}-options`);
  const photo = $(`#compare-${side}-photo`);
  photo.classList.toggle("empty", !product);
  photo.innerHTML = slotPhoto(product);
  input.closest(".compare-slot").classList.toggle("filled", Boolean(product));
  if (!product) {
    if (document.activeElement !== input) input.value = "";
    options.innerHTML = quickPicks(side);
    return;
  }
  if (document.activeElement !== input) input.value = productName(product);
  const variants = state.products.filter(item => item.model === product.model);
  const storages = [...new Set(variants.map(item => item.storage).filter(Boolean))]
    .sort((x, y) => (storageGb(x) ?? 0) - (storageGb(y) ?? 0));
  const colors = [...new Set(variants.filter(item => item.storage === product.storage).map(item => item.color).filter(Boolean))].sort();
  options.innerHTML = `
    ${storages.length > 1 ? `<div class="chip-row" role="group" aria-label="${escapeHtml(t("filters.storage"))}">${chips(storages, product.storage, "data-storage")}</div>` : ""}
    ${colors.length > 1 ? `<div class="chip-row" role="group" aria-label="${escapeHtml(t("compare.color"))}">${chips(colors, product.color, "data-color")}</div>` : ""}
    <p class="slot-price">${priceLine(product)}</p>`;
}

function setSide(side, productId) {
  const ids = pickerIds();
  ids[SIDES.indexOf(side)] = productId;
  setPair(ids);
}

/* ---------- result ---------- */

async function productDetails(product) {
  const currency = product.currency || "GEL";
  const [listings, prices, extremes, specs] = await Promise.all([
    api(`/products/${product.id}/listings?limit=100`),
    api(`/products/${product.id}/prices?limit=100`),
    api(`/products/${product.id}/prices/extremes?currency=${encodeURIComponent(currency)}`),
    api(`/products/${product.id}/specs`),
  ]);
  return { product, listings: listings.items, series: bestPriceSeries(prices.items, currency), extremes, specs: specs.specs };
}

function summaryCard(detail) {
  const { product } = detail;
  const image = product.image_url
    ? `<img src="${escapeHtml(safeUrl(product.image_url))}" alt="" referrerpolicy="no-referrer">`
    : "<span>iPhone</span>";
  return `
    <article class="compare-card">
      <div class="history-product-image${product.image_url ? "" : " no-image"}">${image}</div>
      <div>
        <h3>${escapeHtml(productName(product))}</h3>
        <p class="muted">${escapeHtml(variant(product))}</p>
        <p class="card-price"><strong>${escapeHtml(money(product.lowest_price, product.currency || "GEL"))}</strong></p>
        <p class="card-meta">${escapeHtml(inStock(product) ? t("card.inStockAt", { count: product.available_listing_count }) : t("card.outOfStock"))}</p>
        ${product.lowest_installment_monthly != null ? `<p class="card-installment">${escapeHtml(t("card.installments", { amount: money(product.lowest_installment_monthly) }))}</p>` : ""}
        ${buyVerdict(product)}
      </div>
    </article>`;
}

// A column heading: the phone's photo, name and variant, with its side's colour as in the chart.
function phoneHead(detail, index, note = "") {
  const { product } = detail;
  const photo = product.image_url ? `<img src="${escapeHtml(safeUrl(product.image_url))}" alt="" referrerpolicy="no-referrer">` : "";
  return `
    <th class="phone-head phone-head-${SIDES[index]}">
      <span class="phone-head-photo">${photo}</span>
      <span class="phone-head-text">${escapeHtml(productName(product))}<small>${escapeHtml(variant(product))}</small>${note}</span>
    </th>`;
}

function specTable(details) {
  const wins = [0, 0];
  const rows = ROWS.map(row => {
    const values = details.map(row.show);
    if (values.every(value => !value)) return "";
    const winner = row.plain ? null : rowWinner(row, details);
    if (winner != null) wins[winner] += 1;
    const cell = (value, side) => winner === side
      ? `<td class="spec-win"><span class="spec-val">${escapeHtml(value || "—")}<span class="spec-check" aria-label="${escapeHtml(t("compare.better"))}">✓</span></span></td>`
      : `<td>${escapeHtml(value || "—")}</td>`;
    return `<tr><th scope="row">${escapeHtml(t(`spec.${row.key}`))}</th>${values.map(cell).join("")}</tr>`;
  }).join("");
  const head = details.map((detail, index) =>
    phoneHead(detail, index, `<b class="spec-wins">${escapeHtml(t("compare.wins", { count: wins[index] }))}</b>`)).join("");
  return `
    <div class="table-wrap compare-table"><table class="spec-table">
      <thead><tr><th></th>${head}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

// Each store that lists either phone, with both prices on one row.
function storeTable(details) {
  const stores = new Map();
  details.forEach((detail, index) => {
    for (const listing of detail.listings) {
      if (!stores.has(listing.store_name)) stores.set(listing.store_name, [null, null]);
      stores.get(listing.store_name)[index] = listing;
    }
  });
  const available = listing => listing?.is_available ? Number(listing.current_price) : Infinity;
  // The cheapest in-stock price of each phone gets a tag.
  const cheapest = [0, 1].map(index => Math.min(...[...stores.values()].map(pair => available(pair[index]))));
  const cell = (listing, index) => {
    if (!listing) return '<td class="muted">—</td>';
    const price = escapeHtml(money(listing.current_price, listing.currency));
    const best = listing.is_available && available(listing) === cheapest[index];
    const label = listing.is_available
      ? `<span class="store-price">${price}</span>${best ? `<span class="store-best">${escapeHtml(t("compare.cheapest"))}</span>` : ""}`
      : `<span class="store-price out">${price}</span><small class="muted">${escapeHtml(t("stores.outOfStock"))}</small>`;
    return `<td><a class="store-link${best ? " best" : ""}" href="${escapeHtml(safeUrl(listing.product_url))}" target="_blank" rel="noopener noreferrer">${label}<span class="store-arrow" aria-hidden="true">↗</span></a></td>`;
  };
  // In-stock offers first, cheapest first; out-of-stock stores sink to the bottom.
  const rows = [...stores]
    .sort(([xName, x], [yName, y]) => Math.min(...x.map(available)) - Math.min(...y.map(available)) || xName.localeCompare(yName))
    .map(([name, pair]) => `
      <tr><th scope="row"><span class="store-name"><img class="store-logo" src="/static/img/stores/${storeSlug(name)}.png" alt="" onerror="this.remove()">${escapeHtml(name)}</span></th>${pair.map(cell).join("")}</tr>`)
    .join("");
  return `
    <div class="table-wrap compare-table"><table class="spec-table store-table">
      <thead><tr><th>${escapeHtml(t("stores.store"))}</th>${details.map((detail, index) => phoneHead(detail, index)).join("")}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

// Both best-price histories on one scale; stepped lines like the product chart.
function historyChart(details) {
  if (!details.some(detail => detail.series.length)) return `<p class="empty-inline">${escapeHtml(t("chart.noHistoryYet"))}</p>`;
  const W = 1000, H = 280, left = 80, right = 30, top = 20, bottom = 40;
  const points = details.flatMap(detail => detail.series);
  const times = points.map(point => new Date(point.recorded_at).getTime());
  const start = Math.min(...times);
  const end = Math.max(Date.now(), ...times);
  const prices = points.map(point => point.price);
  const min = Math.min(...prices), max = Math.max(...prices);
  const pad = Math.max((max - min) * 0.1, 1);
  const x = time => left + (time - start) * (W - left - right) / (end - start || 1);
  const y = price => top + (max + pad - price) * (H - top - bottom) / (max - min + 2 * pad);
  const path = series => series.map((point, index) => {
    const px = x(new Date(point.recorded_at).getTime());
    return index === 0 ? `M ${px} ${y(point.price)}` : `H ${px} V ${y(point.price)}`;
  }).join(" ") + ` H ${x(end)}`;
  return `
    <ul class="compare-legend">${details.map((detail, index) => `<li class="compare-key-${SIDES[index]}">${escapeHtml(fullName(detail.product))}</li>`).join("")}</ul>
    <div class="chart-wrap"><svg class="compare-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(t("chart.label"))}">
      ${details.map((detail, index) => (detail.series.length ? `<path class="compare-line compare-line-${SIDES[index]}" d="${path(detail.series)}"/>` : "")).join("")}
      <text class="chart-label" x="${left - 10}" y="${y(max) + 4}" text-anchor="end">${escapeHtml(money(max))}</text>
      ${max !== min ? `<text class="chart-label" x="${left - 10}" y="${y(min) + 4}" text-anchor="end">${escapeHtml(money(min))}</text>` : ""}
      <text class="chart-label" x="${left}" y="${H - 10}">${escapeHtml(dayDate(start))}</text>
      <text class="chart-label" x="${W - right}" y="${H - 10}" text-anchor="end">${escapeHtml(t("chart.today"))}</text>
    </svg></div>`;
}

// The recommended phone's two next steps: its page in All iPhones, and its cheapest store.
function pickActions(detail) {
  const { product } = detail;
  // Listings come in-stock first, cheapest first.
  const offer = detail.listings.find(listing => listing.is_available);
  return `
    <div class="compare-pick-actions">
      <button class="primary-button" type="button" data-open-product="${product.id}">${escapeHtml(t("pick.viewInCatalog"))}</button>
      ${offer ? `<a class="small-button compare-pick-store" href="${escapeHtml(safeUrl(offer.product_url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(t("pick.openAtStore", { store: offer.store_name, price: money(offer.current_price, offer.currency) }))} <svg aria-hidden="true"><use href="#i-external"/></svg></a>` : ""}
    </div>`;
}

// "What's the phone for?": one button per use; the chosen one stays pressed.
function usePicker(chosen) {
  return `
    <fieldset class="use-picker">
      <legend>${escapeHtml(t("use.question"))}</legend>
      <div class="use-options">${USES.map(use => `
        <button class="use-option${use === chosen ? " selected" : ""}" type="button" data-use="${use.key}" aria-pressed="${use === chosen}" title="${escapeHtml(t(`use.${use.key}.hint`))}">${escapeHtml(t(`use.${use.key}`))}</button>`).join("")}
      </div>
    </fieldset>`;
}

// Where each phone is better, side by side: its top three wins that count for this use.
const EDGES_SHOWN = 3;
function edgeLists(details, use) {
  return `
    <div class="compare-edges">${details.map((detail, side) => {
      const list = advantages(details, side, use).slice(0, EDGES_SHOWN);
      return `
      <div class="compare-edge">
        <h3>${escapeHtml(t("pick.betterAt", { name: productName(detail.product) }))}</h3>
        ${list.length ? `<ul>${list.map(edge => `<li>${escapeHtml(edge.text)}</li>`).join("")}</ul>` : `<p class="muted">${escapeHtml(t("pick.noEdge"))}</p>`}
      </div>`;
    }).join("")}
    </div>`;
}

// The pick waits until the visitor says what the phone is for.
function pickBox(details) {
  const use = chosenUse();
  const pick = use && recommend(details, use);
  const result = pick ? `
    <div>
      <p class="compare-pick-headline">${escapeHtml(pick.headline)}</p>
      ${pick.side != null ? pickActions(details[pick.side]) : ""}
      ${edgeLists(details, use)}
      ${details.some(detail => !Object.keys(detail.specs).length) ? `<p class="muted">${escapeHtml(t("pick.missingSpecs"))}</p>` : ""}
    </div>`
    : `<p class="muted">${escapeHtml(t("use.prompt"))}</p>`;
  return `
    <section class="compare-pick" id="comparePick" aria-labelledby="comparePickTitle" aria-live="polite">
      <div class="compare-pick-head">
        <h2 id="comparePickTitle">${escapeHtml(use ? t("pick.titleFor", { use: t(`use.${use.key}.for`) }) : t("pick.title"))}</h2>
        <button class="small-button" type="button" data-share>${escapeHtml(t("compare.share"))}</button>
      </div>
      ${usePicker(use)}
      ${result}
    </section>`;
}

function drawPick(details) {
  const focused = document.activeElement?.closest?.("#comparePick [data-use]")?.dataset.use;
  $("#comparePick").outerHTML = pickBox(details);
  if (focused) $(`#comparePick [data-use="${focused}"]`).focus();
}

function choosePick(useKey) {
  saveUse(useKey);
  drawPick(shownDetails);
}

let renderToken = 0;
// The phones on screen, so choosing a use redraws the pick without refetching.
let shownDetails = null;
// The one phone in the preview, kept so adding the second doesn't fetch it again.
let previewDetail = null;

/*
 * Build the comparison off-screen and wait for its images to decode before showing it:
 * swapping in fresh <img>s directly paints them blank for a frame, so the result blinks.
 */
async function drawComparison(details, token = ++renderToken) {
  const next = document.createElement("div");
  next.innerHTML = comparisonHtml(details);
  const decoded = [...next.querySelectorAll("img")].map(image => image.decode().catch(() => {}));
  await Promise.race([Promise.all(decoded), new Promise(resolve => setTimeout(resolve, 1000))]);
  if (token !== renderToken) return;
  shownDetails = details;
  const result = $("#compareResult");
  result.removeAttribute("aria-busy");
  result.replaceChildren(...next.childNodes);
}

function comparisonHtml(details) {
  return `
    <div class="compare-cards">${details.map(summaryCard).join("")}</div>
    ${pickBox(details)}
    <h2>${escapeHtml(t("compare.specs"))}</h2>
    ${specTable(details)}
    <h2>${escapeHtml(t("stores.title"))}</h2>
    ${storeTable(details)}
    <h2>${escapeHtml(t("compare.history"))}</h2>
    ${historyChart(details)}`;
}

// A message in place of the comparison; it also cancels any comparison still loading.
function showMessage(text, extra = "") {
  renderToken++;
  shownDetails = null;
  const result = $("#compareResult");
  result.removeAttribute("aria-busy");
  result.innerHTML = `<p class="empty-inline">${escapeHtml(text)}</p>${extra}`;
}

/* ---------- preview (fewer than two phones) ---------- */

const PREVIEW_ROWS = ROWS.filter(row => ["price", "chip", "display_size", "refresh_rate", "main_camera", "rear_cameras", "release_year"].includes(row.key));

// The table the comparison will fill: the chosen phone's column now, grey bars for the missing one.
function previewHtml(details) {
  const head = details.map((detail, index) => detail
    ? `<th>${escapeHtml(productName(detail.product))}<small>${escapeHtml(variant(detail.product))}</small></th>`
    : `<th class="muted">${escapeHtml(t(index ? "compare.second" : "compare.first"))}</th>`).join("");
  const rows = PREVIEW_ROWS.map(row => `
    <tr><th scope="row">${escapeHtml(t(`spec.${row.key}`))}</th>${details.map(detail => detail
      ? `<td>${escapeHtml(row.show(detail) || "—")}</td>`
      : '<td><span class="ghost-bar" aria-hidden="true"></span></td>').join("")}</tr>`).join("");
  const hint = details.some(Boolean) ? t("compare.addSecond") : t("compare.prompt");
  return `
    <div class="compare-preview">
      <div class="table-wrap"><table class="spec-table">
        <thead><tr><th></th>${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <p class="compare-preview-hint"><span>${escapeHtml(hint)}</span><b>${escapeHtml(t("compare.verdictSoon"))}</b></p>
    </div>`;
}

async function renderPreview(ids, products) {
  const token = ++renderToken;
  shownDetails = null;
  const result = $("#compareResult");
  const chosen = products.find(Boolean);
  let detail = null;
  if (chosen) {
    try {
      detail = previewDetail?.product === chosen ? previewDetail : await productDetails(chosen);
    } catch (error) {
      if (token === renderToken) showMessage(error.message);
      return;
    }
    if (token !== renderToken) return;
    previewDetail = detail;
  }
  result.removeAttribute("aria-busy");
  result.innerHTML = previewHtml(products.map(product => (product ? detail : null))) + suggestions();
}

// The address bar holds both phones and the use, so the link reopens this exact comparison.
async function copyLink(button) {
  const url = window.location.href;
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    window.prompt(t("compare.copyManually"), url);
    return;
  }
  button.textContent = t("compare.copied");
  setTimeout(() => { button.textContent = t("compare.share"); }, 2000);
}

/* ---------- suggestions ---------- */

// "iPhone 17 Pro eSIM" is the same phone as "iPhone 17 Pro" for comparing.
const family = model => model.replace(/\s+eSIM$/i, "");

// The cheapest in-stock phone of each family, cheapest first; the plain model over its eSIM one.
function familyPhones() {
  const cheapest = new Map();
  const rank = product => [product.model !== family(product.model), priceOf(product)];
  for (const product of state.products.filter(inStock)) {
    const current = cheapest.get(family(product.model));
    const [esim, price] = rank(product);
    if (!current || esim < rank(current)[0] || (esim === rank(current)[0] && price < rank(current)[1])) {
      cheapest.set(family(product.model), product);
    }
  }
  return [...cheapest.values()].sort((x, y) => priceOf(x) - priceOf(y));
}

const SUGGESTIONS_SHOWN = 4;

// The other families closest in price to a chosen phone.
const rivals = chosen => familyPhones()
  .filter(product => family(product.model) !== family(chosen.model))
  .sort((x, y) => Math.abs(priceOf(x) - priceOf(chosen)) - Math.abs(priceOf(y) - priceOf(chosen)))
  .slice(0, SUGGESTIONS_SHOWN);

const pairPhoto = product => product.image_url
  ? `<img src="${escapeHtml(safeUrl(product.image_url))}" alt="" referrerpolicy="no-referrer" loading="lazy">`
  : "<span></span>";

// Neighbouring families whose prices are closest: the hardest calls to make alone.
function suggestions() {
  const phones = familyPhones();
  const gap = ([x, y]) => (priceOf(y) - priceOf(x)) / priceOf(x);
  const pairs = phones.slice(1).map((product, index) => [phones[index], product])
    .sort((x, y) => gap(x) - gap(y))
    .slice(0, SUGGESTIONS_SHOWN);
  if (!pairs.length) return "";
  const widest = Math.max(...pairs.map(([x, y]) => priceOf(y) - priceOf(x))) || 1;
  return `
    <section class="compare-suggestions">
      <h2>${escapeHtml(t("compare.suggested"))}</h2>
      <p class="muted">${escapeHtml(t("compare.suggestedNote"))}</p>
      <div class="pair-cards">${pairs.map(([x, y]) => `
        <button class="pair-card" type="button" data-pair="${x.id},${y.id}">
          <span class="pair-photos">${pairPhoto(x)}<small>vs</small>${pairPhoto(y)}</span>
          <strong>${escapeHtml(`${productName(x)} vs ${productName(y)}`)}</strong>
          <span class="pair-gap"><span>${escapeHtml(t("compare.priceGap"))}</span><b>${escapeHtml(money(priceOf(y) - priceOf(x), x.currency || "GEL"))}</b></span>
          <span class="pair-bar"><i style="width:${Math.max(4, Math.round((priceOf(y) - priceOf(x)) / widest * 100))}%"></i></span>
        </button>`).join("")}
      </div>
    </section>`;
}

function setPair(ids) {
  saveSelection(ids);
  SIDES.forEach((side, index) => renderPicker(side, ids[index]));
  renderComparison(ids);
}

/*
 * Switching storage or color keeps the current comparison on screen until the new one is
 * ready, then swaps it in one go; only a first load shows "Loading…". The phone that
 * didn't change keeps the data already fetched for it.
 */
async function renderComparison(ids) {
  const result = $("#compareResult");
  const products = ids.map(productById);
  $("#compareClear").hidden = products.every(product => !product);
  if (products.some(product => !product)) return renderPreview(ids, products);
  if (products[0].id === products[1].id) return showMessage(t("compare.samePhone"));
  const token = ++renderToken;
  if (!shownDetails) result.innerHTML = `<p class="loading-state">${escapeHtml(t("loading"))}</p>`;
  result.setAttribute("aria-busy", "true");
  try {
    const details = await Promise.all(products.map(product =>
      [...(shownDetails ?? []), previewDetail].find(detail => detail?.product === product) ?? productDetails(product)));
    // A newer pick replaced this one while it loaded.
    if (token !== renderToken) return;
    await drawComparison(details, token);
  } catch (error) {
    if (token === renderToken) showMessage(error.message);
  }
}

/* Draw the page from the a/b ids in the address bar; call once products are loaded. */
export function renderComparePage() {
  if (!state.products.length) return;
  const ids = pickerIds();
  SIDES.forEach((side, index) => renderPicker(side, ids[index]));
  renderComparison(ids);
}

/* "Compare" on a phone's detail: open the page with that phone first. */
export function openCompareWith(productId) {
  const url = new URL(window.location.href);
  url.searchParams.set("a", productId);
  url.searchParams.delete("b");
  window.history.replaceState(window.history.state, "", url);
  showPage("compare", true);
  renderComparePage();
  $("#compare-b-search").focus();
}

// Redraw the phones already on screen in the new language. Refetching would swap in a
// short "Loading…" line first, and the page shrinking under it scrolls you to the top.
onLanguageChange(() => {
  if (state.currentPage !== "compare" || !state.products.length) return;
  const ids = pickerIds();
  SIDES.forEach((side, index) => renderPicker(side, ids[index]));
  const shown = shownDetails?.map(detail => detail.product.id);
  if (shown && shown.every((id, index) => id === ids[index])) drawComparison(shownDetails);
  else renderComparison(ids);
});

export function bindCompare() {
  SIDES.forEach(side => {
    // The slot's photo frame sits beside its search box and chips.
    const photo = document.createElement("div");
    photo.className = "slot-photo empty";
    photo.id = `compare-${side}-photo`;
    $(`#compare-${side}-search`).closest(".compare-slot").prepend(photo);
    // Model hints only (no storage), since storage and color are chosen with the chips.
    attachSuggestions($(`#compare-${side}-search`), {
      suggest: query => searchSuggestions(query).filter(item => state.products.some(product => productName(product) === item.value)),
      onPick: item => {
        $(`#compare-${side}-search`).value = item.value;
        const model = state.products.find(product => productName(product) === item.value)?.model;
        const product = model && defaultVariant(model);
        if (product) setSide(side, product.id);
      },
    });
    // Emptying the box (typing it away or its × button) drops that phone from the comparison
    // and the address bar, so a refresh doesn't bring it back.
    $(`#compare-${side}-search`).addEventListener("input", event => {
      if (!event.target.value.trim() && pickerIds()[SIDES.indexOf(side)] != null) setSide(side, null);
    });
    $(`#compare-${side}-options`).addEventListener("click", event => {
      const chip = event.target.closest(".chip");
      if (chip?.dataset.pick) return setSide(side, Number(chip.dataset.pick));
      const current = productById(pickerIds()[SIDES.indexOf(side)]);
      if (!chip || !current) return;
      const next = chip.dataset.storage
        ? defaultVariant(current.model, chip.dataset.storage)
        : state.products.find(product => product.model === current.model
          && product.storage === current.storage && product.color === chip.dataset.color);
      if (next) setSide(side, next.id);
    });
  });
  // Clear both phones; added here because index.html is baked into the backend image.
  const clear = document.createElement("button");
  clear.className = "small-button";
  clear.id = "compareClear";
  clear.type = "button";
  clear.hidden = true;
  clear.dataset.i18n = "compare.clear";
  clear.textContent = t("compare.clear");
  clear.addEventListener("click", () => setPair([null, null]));
  $("#compareTitle").closest(".section-heading").append(clear);
  $("#compareResult").addEventListener("click", event => {
    const useButton = event.target.closest("[data-use]");
    if (useButton && shownDetails) return choosePick(useButton.dataset.use);
    const shareButton = event.target.closest("[data-share]");
    if (shareButton) return copyLink(shareButton);
    const pairButton = event.target.closest("[data-pair]");
    if (pairButton) return setPair(pairButton.dataset.pair.split(",").map(Number));
    const button = event.target.closest("[data-open-product]");
    if (button) openProductInCatalog(button.dataset.openProduct);
  });
  $("#selectedCompareButton").addEventListener("click", () => {
    if (state.selectedId != null) openCompareWith(state.selectedId);
  });
}

// Selecting text on focus makes it quick to type a different model over the current one.
document.addEventListener("focusin", event => {
  if (event.target.matches?.(".compare-slot input")) event.target.select();
});
