const BEGIN_CHECKOUT_KEY = "khush_begin_checkout_tracked";
/**
 * Meta catalog rows are one per SKU grouped by item_group_id = product Mongo _id.
 * We send that product _id as content_ids, so the type must be "product_group".
 */
const META_CONTENT_TYPE = "product_group";
const ADD_TO_CART_DEDUPE_MS = 5000;

/**
 * Meta Pixel events are fired here via fbq (not Meta Event Setup Tool button rules).
 * autoConfig is disabled in index.html so Meta does not auto-track button clicks (duplicates).
 * In Events Manager → delete any automatic "Event Setup Tool" rules to avoid duplicates.
 *
 * Funnel mapping (Meta → OpenAI):
 * - PageView        → page_viewed (every route in MainLayout)
 * - ViewContent     → contents_viewed (product page)
 * - AddToCart       → items_added
 * - ViewCart        → custom view_cart
 * - InitiateCheckout→ checkout_started
 * - AddPaymentInfo  → custom add_payment_info
 * - Purchase        → order_created (/order/thank-you, NOT /orders)
 */

import { isDebug } from "../services/config.js";
import { debugInfo } from '../utils/debugLog.js';

function logPixel(event, payload) {
  if (!isDebug()) return;
  debugInfo("[Meta Pixel]", event, payload ?? "");
}

function logOpenaiPixel(event, payload) {
  if (!isDebug()) return;
  debugInfo("[OpenAI Pixel]", event, payload ?? "");
}

/** OpenAI amounts use ISO 4217 minor units (paise for INR). */
function toMinorAmount(value) {
  const n = parsePrice(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(n * 100);
}

function openaiContent({ id, name, quantity = 1, price, currency }) {
  const item = {
    id: id != null ? String(id) : undefined,
    name: name || undefined,
    content_type: "product",
    quantity: Math.max(1, Math.round(Number(quantity) || 1)),
  };
  const amount = toMinorAmount(price);
  if (amount != null) {
    item.amount = amount;
    if (currency) item.currency = currency;
  }
  return item;
}

function trackOpenai(eventName, data, options) {
  if (typeof window === "undefined" || typeof window.oaiq !== "function") {
    if (import.meta.env.DEV) {
      logOpenaiPixel(`${eventName} (oaiq missing — set VITE_OPENAI_PIXEL_ID in .env)`, data);
    }
    return;
  }
  try {
    if (options) {
      window.oaiq("measure", eventName, data, options);
    } else {
      window.oaiq("measure", eventName, data);
    }
    logOpenaiPixel(eventName, data);
  } catch (err) {
    if (import.meta.env.DEV) {
      logOpenaiPixel(`${eventName} failed`, err?.message || err);
    }
  }
}

function trackOpenaiCustom(customEventName, data, options) {
  trackOpenai("custom", { type: "custom", ...data }, {
    custom_event_name: customEventName,
    ...options,
  });
}

export function parsePrice(value) {
  if (typeof value === "number" && !Number.isNaN(value)) return value;
  const n = Number(String(value ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function buildEcommerceItem({ id, name, price, quantity = 1, variant }) {
  return {
    item_id: id != null ? String(id) : undefined,
    item_name: name ?? undefined,
    price: price != null ? Number(price) : undefined,
    quantity: Number(quantity) || 1,
    item_variant: variant != null ? String(variant) : undefined,
  };
}

/** Line item shape for Meta contents payloads. */
export function cartRowToEcommerceItem(row) {
  const item = row?.itemId;
  const id = item?._id ?? item?.id ?? row?.guestProductId ?? row?.id;
  return buildEcommerceItem({
    id,
    name: item?.name ?? row?.title,
    price: row?.unitPrice != null ? Number(row.unitPrice) : undefined,
    quantity: row?.quantity ?? 1,
    variant: row?.variant?.sku,
  });
}

/** Meta `contents` entry; `item_price` only when the unit price is known. */
function metaContent({ id, quantity = 1, price }) {
  const row = { id: String(id), quantity: Number(quantity) || 1 };
  if (price != null && price !== "") {
    const n = parsePrice(price);
    if (Number.isFinite(n) && n > 0) row.item_price = n;
  }
  return row;
}

/**
 * The index.html snippet (or pixelBootstrap fallback) already sends the Meta PageView
 * for the document load. Skip the first SPA PageView when it is for that same URL so
 * each page load counts once and each later route change counts once.
 */
const INITIAL_PAGE_PATH =
  typeof window !== "undefined"
    ? `${window.location.pathname}${window.location.search}`
    : "";
let initialMetaPageViewHandled = false;

function shouldSkipMetaPageView(pagePath) {
  if (initialMetaPageViewHandled) return false;
  initialMetaPageViewHandled = true;
  if (typeof window === "undefined" || !window.__KHUSH_META_PIXEL_ID__) return false;
  return !pagePath || pagePath === INITIAL_PAGE_PATH;
}

function trackMeta(event, payload = {}, options) {
  if (typeof window === "undefined" || typeof window.fbq !== "function") {
    if (import.meta.env.DEV) {
      logPixel(`${event} (fbq missing — set VITE_META_PIXEL_ID in .env)`, payload);
    }
    return;
  }
  if (options) {
    window.fbq("track", event, payload, options);
  } else {
    window.fbq("track", event, payload);
  }
  logPixel(event, payload);
}

function trackMetaCustom(event, payload = {}) {
  if (typeof window === "undefined" || typeof window.fbq !== "function") {
    if (import.meta.env.DEV) {
      logPixel(`${event} (fbq missing — set VITE_META_PIXEL_ID in .env)`, payload);
    }
    return;
  }
  window.fbq("trackCustom", event, payload);
  logPixel(`Custom:${event}`, payload);
}

export function trackPixelPageView(pagePath) {
  if (shouldSkipMetaPageView(pagePath)) {
    if (import.meta.env.DEV) {
      logPixel("PageView skipped (already sent by the page-load snippet)", pagePath);
    }
  } else {
    trackMeta("PageView", pagePath ? { page_path: pagePath } : {});
  }
  trackOpenai("page_viewed", {
    type: "contents",
    contents: pagePath
      ? [{ id: pagePath, name: pagePath, content_type: "page" }]
      : [],
  });
}

export function trackPixelViewItem({ id, name, price, currency = "INR" }) {
  const value = parsePrice(price);
  trackMeta("ViewContent", {
    content_type: META_CONTENT_TYPE,
    content_ids: id ? [String(id)] : [],
    contents: id ? [metaContent({ id, quantity: 1, price: value })] : [],
    content_name: name,
    value,
    currency,
  });
  const amount = toMinorAmount(value);
  trackOpenai("contents_viewed", {
    type: "contents",
    ...(amount != null ? { amount, currency } : {}),
    contents: id
      ? [openaiContent({ id, name, price: value, currency })]
      : [],
  });
}

export function trackPixelAddToCart({
  id,
  name,
  price,
  quantity = 1,
  currency = "INR",
  /** Set for Buy Now so the event is not skipped after a recent Add To Cart click. */
  skipDedupe = false,
}) {
  const productId = id != null ? String(id) : "unknown";
  const qty = Number(quantity) || 1;
  const dedupeKey = `khush_atc_${productId}_${qty}`;
  const now = Date.now();

  if (!skipDedupe) {
    try {
      const last = sessionStorage.getItem(dedupeKey);
      if (last && now - Number(last) < ADD_TO_CART_DEDUPE_MS) {
        if (import.meta.env.DEV) {
          logPixel("AddToCart skipped (dedupe)", { id: productId, quantity: qty });
        }
        return;
      }
      sessionStorage.setItem(dedupeKey, String(now));
    } catch {
      // ignore storage errors
    }
  }

  const unitPrice = parsePrice(price);
  const value = unitPrice * qty;
  const eventID = `add_to_cart_${productId}_${Math.floor(now / ADD_TO_CART_DEDUPE_MS)}`;

  trackMeta(
    "AddToCart",
    {
      content_type: META_CONTENT_TYPE,
      content_ids: id ? [productId] : [],
      contents: id ? [metaContent({ id: productId, quantity: qty, price: unitPrice })] : [],
      content_name: name,
      value,
      currency,
    },
    { eventID },
  );

  const amount = toMinorAmount(value);
  trackOpenai(
    "items_added",
    {
      type: "contents",
      ...(amount != null ? { amount, currency } : {}),
      contents: id
        ? [openaiContent({ id: productId, name, quantity: qty, price: unitPrice, currency })]
        : [],
    },
    { event_id: eventID },
  );
  return true;
}

export function trackPixelViewCart({ items, value, currency = "INR" }) {
  const contentIds = (items || [])
    .map((row) => row.item_id ?? row.id)
    .filter(Boolean);
  trackMetaCustom("ViewCart", {
    content_type: META_CONTENT_TYPE,
    content_ids: contentIds,
    contents: (items || [])
      .filter((row) => row.item_id ?? row.id)
      .map((row) =>
        metaContent({ id: row.item_id ?? row.id, quantity: row.quantity ?? 1, price: row.price }),
      ),
    value: value != null ? Number(value) : undefined,
    currency,
    num_items: (items || []).reduce(
      (sum, row) => sum + (Number(row?.quantity) || 1),
      0,
    ),
  });
  const amount = toMinorAmount(value);
  trackOpenaiCustom("view_cart", {
    ...(amount != null ? { amount, currency } : {}),
    contents: (items || [])
      .map((row) =>
        openaiContent({
          id: row.item_id ?? row.id,
          name: row.item_name ?? row.name,
          quantity: row.quantity,
          price: row.price,
          currency,
        }),
      )
      .filter((row) => row.id),
  });
}

export function trackPixelRemoveFromCart({ id, name, price, quantity = 1, currency = "INR" }) {
  const qty = Number(quantity) || 1;
  const value = parsePrice(price) * qty;
  trackMetaCustom("RemoveFromCart", {
    content_type: META_CONTENT_TYPE,
    content_ids: id ? [String(id)] : [],
    contents: id ? [metaContent({ id, quantity: qty, price })] : [],
    content_name: name,
    value,
    currency,
    num_items: qty,
  });
  const amount = toMinorAmount(value);
  trackOpenaiCustom("remove_from_cart", {
    ...(amount != null ? { amount, currency } : {}),
    contents: id
      ? [openaiContent({ id, name, quantity: qty, price, currency })]
      : [],
  });
}

export function trackPixelBeginCheckout({
  items,
  value,
  currency = "INR",
  numItems,
}) {
  const parsedValue = parsePrice(value);
  const count =
    numItems ??
    (Array.isArray(items)
      ? items.reduce((sum, row) => sum + (Number(row?.quantity) || 1), 0)
      : 0);
  trackMeta("InitiateCheckout", {
    value: parsedValue,
    currency,
    num_items: count,
    content_type: META_CONTENT_TYPE,
    content_ids: (items || []).map((row) => row.item_id ?? row.id).filter(Boolean).map(String),
    contents: (items || [])
      .filter((row) => row.item_id ?? row.id)
      .map((row) =>
        metaContent({ id: row.item_id ?? row.id, quantity: row.quantity ?? 1, price: row.price }),
      ),
  });
  const amount = toMinorAmount(parsedValue);
  trackOpenai("checkout_started", {
    type: "contents",
    ...(amount != null ? { amount, currency } : {}),
    contents: (items || [])
      .map((row) =>
        openaiContent({
          id: row.item_id ?? row.id,
          name: row.item_name ?? row.name,
          quantity: row.quantity,
          price: row.price,
          currency,
        }),
      )
      .filter((row) => row.id),
  });
}

/** Clear so the cart Checkout button can fire InitiateCheckout again in the same tab. */
export function resetPixelBeginCheckoutSession() {
  try {
    sessionStorage.removeItem(BEGIN_CHECKOUT_KEY);
  } catch {
    // ignore storage errors
  }
}

/** Meta InitiateCheckout once per checkout attempt (cart button sets the guard). */
export function trackPixelBeginCheckoutOnce(params) {
  if (typeof sessionStorage !== "undefined") {
    if (sessionStorage.getItem(BEGIN_CHECKOUT_KEY)) {
      if (import.meta.env.DEV) {
        logPixel("InitiateCheckout skipped (already tracked this session)");
      }
      return false;
    }
    sessionStorage.setItem(BEGIN_CHECKOUT_KEY, "1");
  }
  trackPixelBeginCheckout(params);
  return true;
}

export function trackPixelAddPaymentInfo({ value, currency = "INR", contents }) {
  const metaContents = (contents || [])
    .filter((row) => row?.id)
    .map((row) => metaContent({ id: row.id, quantity: row.quantity ?? 1, price: row.item_price ?? row.price }));
  trackMeta("AddPaymentInfo", {
    value: parsePrice(value),
    currency,
    content_type: META_CONTENT_TYPE,
    content_ids: metaContents.map((row) => row.id),
    contents: metaContents,
  });
  const amount = toMinorAmount(value);
  trackOpenaiCustom("add_payment_info", {
    ...(amount != null ? { amount, currency } : {}),
    contents: (contents || [])
      .map((row) =>
        openaiContent({
          id: row.id,
          quantity: row.quantity,
          currency,
        }),
      )
      .filter((row) => row.id),
  });
}

/**
 * Purchase (Meta + OpenAI). eventID = order.orderId so the server-side CAPI Purchase dedupes.
 * Returns false (and sends nothing) when the order value is unknown/0 — callers must pass
 * the server order total, never a placeholder 0.
 */
export function trackPixelPurchase(conversion) {
  const value = Number(conversion?.value);
  if (!conversion?.orderId || !Number.isFinite(value) || value <= 0) {
    if (import.meta.env.DEV) {
      logPixel("Purchase skipped (missing orderId or order value)", conversion);
    }
    return false;
  }
  const currency = conversion?.currency || "INR";
  const items = Array.isArray(conversion?.items) ? conversion.items : [];
  const contentIds = items.map((row) => row.id).filter(Boolean).map(String);
  const contents = items
    .filter((row) => row.id)
    .map((row) => metaContent({ id: row.id, quantity: row.quantity ?? 1, price: row.price }));
  const numItems =
    conversion?.numItems ??
    contents.reduce((sum, row) => sum + (row.quantity || 1), 0);

  const eventID = String(conversion.orderId);
  trackMeta(
    "Purchase",
    {
      value,
      currency,
      content_type: META_CONTENT_TYPE,
      content_ids: contentIds,
      contents,
      num_items: numItems,
    },
    { eventID },
  );

  const amount = toMinorAmount(value);
  trackOpenai(
    "order_created",
    {
      type: "contents",
      ...(amount != null ? { amount, currency } : {}),
      contents: items
        .map((row) =>
          openaiContent({
            id: row.id,
            name: row.name,
            quantity: row.quantity,
            price: row.price,
            currency,
          }),
        )
        .filter((row) => row.id),
    },
    { event_id: eventID },
  );
  return true;
}
