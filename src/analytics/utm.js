const UTM_STORAGE_KEY = "khush_analytics_utm";
/** Survives new tabs and return visits so orders days later still credit the link. */
const UTM_PERSISTED_KEY = "khush_analytics_utm_persisted";
const UTM_ATTRIBUTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Ad-click params kept together (fbclid = Meta click id, used to build _fbc for orders). */
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid"];
/** First URL of this browser session (fallback landingUrl when no ad params were present). */
const SESSION_LANDING_KEY = "khush_analytics_landing";

function rememberSessionLanding(url) {
  try {
    if (!sessionStorage.getItem(SESSION_LANDING_KEY)) {
      sessionStorage.setItem(SESSION_LANDING_KEY, JSON.stringify({ url, at: Date.now() }));
    }
  } catch {
    /* ignore */
  }
}

export function captureUtmFromUrl(url = typeof window !== "undefined" ? window.location.href : "") {
  if (!url) return {};
  try {
    const params = new URL(url).searchParams;
    const utm = {};
    for (const key of UTM_KEYS) {
      const val = params.get(key);
      if (val) utm[key] = val;
    }
    if (typeof window !== "undefined") rememberSessionLanding(url);
    if (Object.keys(utm).length && typeof window !== "undefined") {
      try {
        // Same fbclid seen again (e.g. re-capture on the same landing URL) keeps its original
        // click time + landing URL so the derived fbc stays stable.
        const prev = readPersistedRecord();
        const sameClick = prev?.utm && prev.utm.fbclid && prev.utm.fbclid === utm.fbclid;
        const at = sameClick ? Number(prev.at) || Date.now() : Date.now();
        const landingUrl = sameClick && prev.landingUrl ? prev.landingUrl : url;
        sessionStorage.setItem(UTM_STORAGE_KEY, JSON.stringify(utm));
        localStorage.setItem(UTM_PERSISTED_KEY, JSON.stringify({ utm, at, landingUrl }));
      } catch {
        /* ignore */
      }
    }
    return utm;
  } catch {
    return {};
  }
}

function readPersistedRecord() {
  try {
    const raw = localStorage.getItem(UTM_PERSISTED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.utm || Date.now() - Number(parsed.at || 0) > UTM_ATTRIBUTION_WINDOW_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Ad-click context for order attribution: stored UTM/fbclid, the time they were captured and
 * the landing URL (ad landing if known, else the first URL of this session).
 */
export function getStoredLandingContext() {
  const utm = getStoredUtm();
  const record = readPersistedRecord();
  let landingUrl = record?.landingUrl;
  let at = record?.at != null ? Number(record.at) : undefined;
  if (!landingUrl) {
    try {
      const raw = sessionStorage.getItem(SESSION_LANDING_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      landingUrl = parsed?.url;
      if (at == null && parsed?.at != null) at = Number(parsed.at);
    } catch {
      /* ignore */
    }
  }
  return { utm, landingUrl, at };
}

function readPersistedUtm() {
  try {
    const raw = localStorage.getItem(UTM_PERSISTED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed?.utm || Date.now() - Number(parsed.at || 0) > UTM_ATTRIBUTION_WINDOW_MS) {
      localStorage.removeItem(UTM_PERSISTED_KEY);
      return {};
    }
    return parsed.utm;
  } catch {
    return {};
  }
}

export function getStoredUtm() {
  try {
    const raw = sessionStorage.getItem(UTM_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch {
    /* fall through */
  }
  return readPersistedUtm();
}

export function utmFieldsForPayload() {
  const utm = getStoredUtm();
  return {
    utmSource: utm.utm_source,
    utmMedium: utm.utm_medium,
    utmCampaign: utm.utm_campaign,
    utmContent: utm.utm_content,
    utmTerm: utm.utm_term,
    meta: Object.keys(utm).length ? { utm } : undefined,
  };
}
