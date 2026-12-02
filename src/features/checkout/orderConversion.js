import { trackEvent, trackPixelPurchase } from '../../analytics'
import { ROUTES } from '../../utils/constants'

function positiveNumber(value) {
  if (value == null || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * Order total from a server order document (create / verify / GET order response).
 * Uses the total before wallet credit so wallet-paid orders still report their real value
 * (pricing.finalPayable is what is left to pay after wallet). Undefined when unknown.
 */
export function getServerOrderValue(order) {
  if (!order || typeof order !== 'object') return undefined
  const pricing = order.pricing ?? {}
  return (
    positiveNumber(pricing.finalPayableBeforeWallet) ??
    positiveNumber(pricing.finalPayable) ??
    positiveNumber(order.finalPayableBeforeWallet) ??
    positiveNumber(order.finalPayable) ??
    positiveNumber(order.totalAmount)
  )
}

/** Conversion payload (thank-you page shape) built from a server order document. */
export function buildConversionFromOrder(order, currency = 'INR') {
  const state = buildThankYouNavigateState({
    orderId: order?.orderId,
    value: getServerOrderValue(order),
    currency,
    items: Array.isArray(order?.items) ? order.items : [],
  })
  return state.conversion
}

/** A conversion we can send as Purchase: has orderId, a positive value and line items. */
export function isCompleteConversion(conversion) {
  return Boolean(
    conversion?.orderId &&
      positiveNumber(conversion?.value) != null &&
      Array.isArray(conversion?.items) &&
      conversion.items.length > 0,
  )
}

/**
 * Build router state for the order thank-you page (includes conversion payload).
 * `value` should be the server order total (getServerOrderValue); when unknown it stays
 * undefined and the thank-you page fetches the order instead of sending value 0.
 */
export function buildThankYouNavigateState({
  orderId,
  paymentMode,
  value,
  currency = 'INR',
  items = [],
}) {
  const lineItems = (Array.isArray(items) ? items : [])
    .map((item) => {
      const ref = item?.itemId ?? item?.item ?? item?.product
      // Order documents carry itemId as a plain ObjectId string; cart rows carry it populated.
      const refId = typeof ref === 'string' || typeof ref === 'number' ? ref : null
      const product = ref && typeof ref === 'object' ? ref : item
      const id =
        refId ??
        product?._id ??
        product?.id ??
        item?.productId ??
        item?.sku ??
        null
      if (!id) return null
      return {
        id: String(id),
        quantity: Number(item?.quantity) || 1,
        name: product?.name ?? item?.name ?? undefined,
        price:
          item?.unitPrice != null
            ? Number(item.unitPrice)
            : item?.finalPayable != null
              ? Number(item.finalPayable)
              : undefined,
      }
    })
    .filter(Boolean)

  const numItems = lineItems.reduce((sum, row) => sum + (row.quantity || 1), 0)

  return {
    orderId,
    orderSuccess: true,
    paymentMode,
    conversion: {
      orderId: orderId != null ? String(orderId) : undefined,
      value: positiveNumber(value),
      currency,
      numItems,
      items: lineItems,
    },
  }
}

function purchaseStorageKey(orderId) {
  return `khush_purchase_tracked_${orderId}`
}

/**
 * Fire purchase conversions once per order per session (thank-you page only).
 * Meta Pixel Purchase + OpenAI Ads `order_created`.
 */
export function trackOrderConversion(conversion) {
  const orderId = conversion?.orderId
  if (!orderId) return

  try {
    if (typeof sessionStorage !== 'undefined') {
      const key = purchaseStorageKey(orderId)
      if (sessionStorage.getItem(key)) return
      sessionStorage.setItem(key, '1')
    }
  } catch {
    // Private mode / blocked storage — still fire conversion once this visit.
  }

  try {
    // Never report a Purchase with value 0 / no items (e.g. router state lost) — the
    // thank-you page fetches the order first; if that fails we skip the pixel instead.
    if (isCompleteConversion(conversion)) trackPixelPurchase(conversion)
  } catch {
    // Pixel failures must not block internal order_confirmed analytics.
  }

  const value = Number(conversion.value || 0)
  const currency = conversion.currency || 'INR'
  const items = Array.isArray(conversion.items) ? conversion.items : []
  const contentIds = items.map((row) => row.id).filter(Boolean)
  const numItems =
    conversion.numItems ??
    items.reduce((sum, row) => sum + (row.quantity || 1), 0)

  trackEvent({
    eventType: 'order_confirmed',
    orderId: String(orderId),
    cartValue: value,
    currency,
    referenceId: `order_confirmed:${orderId}`,
    meta: { numItems, itemIds: contentIds, source: 'thank_you_page' },
  })
}

export function navigateToThankYou(navigate, params, options = {}) {
  navigate(ROUTES.ORDER_THANK_YOU, {
    ...options,
    state: buildThankYouNavigateState(params),
  })
}

export function buildOrderFailedNavigateState({
  orderId,
  paymentMode,
  reason = 'payment_failed',
  message,
  value,
}) {
  return {
    orderId,
    paymentMode,
    reason,
    message,
    value: value != null ? Number(value) : undefined,
  }
}

export function buildOrderCancelledNavigateState({
  orderId,
  itemId,
  reason,
  paymentMode,
  isCod,
}) {
  return {
    orderId,
    itemId,
    reason,
    paymentMode,
    isCod,
  }
}

function eventStorageKey(prefix, id) {
  return `khush_${prefix}_tracked_${id}`
}

export function trackOrderFailedEvent(payload = {}) {
  const orderId = payload?.orderId
  const reason = payload?.reason || 'payment_failed'
  const key = orderId ? eventStorageKey('payment_failed', orderId) : null

  if (key && typeof sessionStorage !== 'undefined') {
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
  }

  trackEvent({
    eventType: 'payment_failed',
    orderId: orderId ? String(orderId) : undefined,
    referenceId: orderId ? `payment_failed:${orderId}:client` : undefined,
    meta: {
      reason,
      paymentMode: payload?.paymentMode,
      message: payload?.message,
      source: 'order_failed_page',
    },
  })
}

export function trackOrderCancelledEvent(payload = {}) {
  const orderId = payload?.orderId
  const itemId = payload?.itemId
  const key =
    orderId && itemId
      ? eventStorageKey('order_cancelled', `${orderId}_${itemId}`)
      : orderId
        ? eventStorageKey('order_cancelled', orderId)
        : null

  if (key && typeof sessionStorage !== 'undefined') {
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
  }

  trackEvent({
    eventType: 'order_cancelled',
    orderId: orderId ? String(orderId) : undefined,
    meta: {
      itemId: itemId ? String(itemId) : undefined,
      reason: payload?.reason,
      paymentMode: payload?.paymentMode,
    },
  })
}

export function navigateToOrderFailed(navigate, params, options = {}) {
  navigate(ROUTES.ORDER_FAILED, {
    ...options,
    state: buildOrderFailedNavigateState(params),
  })
}

export function navigateToOrderCancelled(navigate, params, options = {}) {
  navigate(ROUTES.ORDER_CANCELLED, {
    ...options,
    state: buildOrderCancelledNavigateState(params),
  })
}
