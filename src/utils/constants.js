export const ROUTES = {
  HOME: '/',
  CART: '/cart',
  WISHLIST: '/wishlist',
  PRODUCT: '/product/:slug/:id',
  AUTH: '/auth',
  CHECKOUT: '/checkout',
  CHECKOUT_NIMBLE_CALLBACK: '/checkout/nimble/callback',
  ORDER_THANK_YOU: '/order/thank-you',
  ORDER_FAILED: '/order/failed',
  ORDER_CANCELLED: '/order/cancelled',
  SEARCH: '/search',
  /** Category shop pages */
  MEN: '/men',
  WOMEN: '/women',
  ALL_PRODUCTS: '/products',
  /** Section explore (Explore More from home sections): /section/:sectionId */
  SECTION_EXPLORE: '/section/:sectionId',
  /** Shaktiman limited-edition collection */
  SHAKTIMAN_COLLECTION: '/collections/shaktiman',
  ACCOUNT: '/account',
  PROFILE_UPDATE: '/account/profile-update',
  ORDERS: '/orders',
  /** Track single order item: /orders/track/:orderId/:itemId */
  ORDER_TRACK: '/orders/track/:orderId/:itemId',
  NOTIFICATIONS: '/notifications',
  COUPONS: '/coupons',
  WALLET: '/wallet',
  REFER_EARN: '/refer-earn',
  REDEEM_COINS: '/redeem-coins',
  GIFTCARD: '/giftcard',
  ADDRESS: '/address',
  COMMUNITY: '/community',
  /** Auth + role gateway — redirects to feed or profile dashboard */
  COMMUNITY_ENTER: '/community/enter',
  COMMUNITY_FEED: '/community/feed',
  COMMUNITY_SEARCH: '/community/feed/search',
  COMMUNITY_REELS: '/community/feed/reels',
  COMMUNITY_PROFILE: '/community/feed/profile',
  COMMUNITY_CREATE_JOIN: '/community/feed/create',
  COMMUNITY_SAVED: '/community/feed/saved',
  REFUND_CANCEL_POLICY: '/refund-cancel-policy',
  RETURN_POLICY: '/return-policy',
  PAYMENT_POLICY: '/payment-policy',
  SHIPPING_DELIVERY_POLICY: '/shipping-delivery-policy',
  FAQS: '/faqs',
  ABOUT_US: '/about-us',
  CONTACT_US: '/contact-us',
  TERMS_CONDITIONS: '/terms-conditions',
  PRIVACY_POLICY: '/privacy-policy',
  DELETE_ACCOUNT: '/delete-account',
  /** Fashion Stories blog listing; detail at /blog/:slug */
  BLOG: '/blog',
  BLOG_DETAIL: '/blog/:slug',
}

export function getBlogPath(slug) {
  return slug ? `/blog/${encodeURIComponent(slug)}` : '/blog'
}

/** Fullscreen reels feed, optionally deep-linked to one reel */
export function getCommunityReelsPath(reelId) {
  if (!reelId) return ROUTES.COMMUNITY_REELS
  return `${ROUTES.COMMUNITY_REELS}?reelId=${encodeURIComponent(String(reelId))}`
}

function slugifyPart(value) {
  if (!value) return ''
  return String(value)
    .toLowerCase()
    .replace(/['".,!?()[\]{}:;@#$%^&*+=~`|\\/<>]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

export function toSlug(value) {
  return slugifyPart(value)
}

/**
 * Build SEO-friendly product URL.
 * - getProductPath('123') => '/product/123' (fallback)
 * - getProductPath('123', 'Elegant Cotton Kurti', 'Soft breathable fabric')
 *   => '/product/elegant-cotton-kurti-soft-breathable-fabric/123'
 */
export function getProductPath(id, name = '', shortDescription = '') {
  const idStr = id != null ? String(id) : ''
  if (!idStr) return '/product'
  const slug = `${slugifyPart(name)} `.trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  if (!slug) return `/product/${idStr}`
  return `/product/${slug}/${idStr}`
}

/**
 * One share link for every device. The product name is in the path.
 * iPhone opens the App Store, Android opens the Play Store, a computer opens the product page.
 * - getProductSharePath('123', 'Pink Floral Cotton Kurti')
 *   => '/go/pink-floral-cotton-kurti/123'
 */
export function getProductSharePath(id, name = '') {
  const idStr = id != null ? String(id) : ''
  if (!idStr) return '/go'
  const slug = slugifyPart(name)
  if (!slug) return `/go/${idStr}`
  return `/go/${slug}/${idStr}`
}

/** Public share URL. Product name is in the path, like a Myntra link. */
export function getProductShareUrl(origin, id, name = '') {
  let base = String(origin || 'https://www.khushpehno.com').replace(/\/$/, '')
  if (base === 'https://khushpehno.com' || base === 'http://khushpehno.com') {
    base = 'https://www.khushpehno.com'
  }
  return `${base}${getProductSharePath(id, name)}`
}

/** Build search URL with ids + optional SEO slugs for category/subcategory. */
export function getSearchPath({
  sectionId,
  categoryId,
  subcategoryId,
  categoryName,
  subcategoryName,
} = {}) {
  const params = new URLSearchParams()
  if (sectionId) params.set('sectionId', String(sectionId))
  if (categoryId) params.set('categoryId', String(categoryId))
  if (subcategoryId) params.set('subcategoryId', String(subcategoryId))
  const categorySlug = toSlug(categoryName)
  const subcategorySlug = toSlug(subcategoryName)
  if (categorySlug) params.set('categorySlug', categorySlug)
  if (subcategorySlug) params.set('subcategorySlug', subcategorySlug)
  const q = params.toString()
  return q ? `${ROUTES.SEARCH}?${q}` : ROUTES.SEARCH
}

/** Build section explore URL: getSectionExplorePath('sectionId') => '/section/sectionId' */
export function getSectionExplorePath(sectionId) {
  return sectionId ? `/section/${sectionId}` : '/search'
}

/** Build order track URL: getOrderTrackPath('ORD-123', 'itemId') => '/orders/track/ORD-123/itemId' */
// sku names the size when an order has the same product twice.
export function getOrderTrackPath(orderId, itemId, sku = null) {
  const query = sku ? `?sku=${encodeURIComponent(sku)}` : ''
  return orderId && itemId ? `/orders/track/${orderId}/${itemId}${query}` : ROUTES.ORDERS
}
