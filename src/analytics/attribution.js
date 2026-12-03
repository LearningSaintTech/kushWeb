import { getStoredLandingContext } from "./utm.js";

const ATTRIBUTION_UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

function readCookie(name) {
  try {
    if (typeof document === "undefined" || !document.cookie) return undefined;
    const prefix = `${name}=`;
    const hit = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix));
    if (!hit) return undefined;
    const value = decodeURIComponent(hit.slice(prefix.length));
    return value || undefined;
  } catch {
    return undefined;
  }
}

function clean(value, max = 1000) {
  if (value == null) return undefined;
  const str = String(value).trim();
  return str ? str.slice(0, max) : undefined;
}

/**
 * Ad attribution sent with order-create requests (server-side Conversions API Purchase).
 * Keys: fbc, fbp, fbclid, utm_*, landingUrl. Empty keys are omitted; returns undefined when
 * nothing is known. Never throws.
 */
export function buildOrderAttribution() {
  try {
    const { utm = {}, landingUrl, at } = getStoredLandingContext();
    const fbclid = clean(utm.fbclid, 500);
    let fbc = clean(readCookie("_fbc"), 600);
    if (!fbc && fbclid) {
      const ts = Number.isFinite(Number(at)) && Number(at) > 0 ? Math.round(Number(at)) : Date.now();
      fbc = `fb.1.${ts}.${fbclid}`;
    }
    const out = {
      fbc,
      fbp: clean(readCookie("_fbp"), 200),
      fbclid,
      landingUrl: clean(landingUrl, 2000),
    };
    for (const key of ATTRIBUTION_UTM_KEYS) out[key] = clean(utm[key], 300);
    for (const key of Object.keys(out)) {
      if (out[key] === undefined) delete out[key];
    }
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}

/** Spread into an order-create body: `{ ...body, ...orderAttributionField() }`. */
export function orderAttributionField() {
  const attribution = buildOrderAttribution();
  return attribution ? { attribution } : {};
}
