import { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react'
import { useSelector } from 'react-redux'
import { useAuth } from '../../app/context/AuthContext'
import { wishlistService } from '../../services/wishlist.service.js'
import { cartService } from '../../services/cart.service.js'
import { trackEvent } from '../../analytics'

const STORAGE_KEY_CART = 'khush_cart'
const STORAGE_KEY_WISHLIST = 'khush_wishlist'

/** Persist context across Vite HMR so Provider/consumer stay in sync after hot updates. */
const CartWishlistContext =
  import.meta.hot?.data?.CartWishlistContext ?? createContext(null)
if (import.meta.hot) {
  import.meta.hot.data.CartWishlistContext = CartWishlistContext
}

function loadCart() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CART)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

/**
 * Key for one guest cart line. Each size is its own line (M and L of the same top are two lines),
 * so lines are keyed by SKU. Old lines saved before sizes were stored fall back to the product id.
 */
export function guestCartLineKey(line) {
  return String(line?.sku || line?.variant?.sku || line?.id || '')
}

function loadWishlist() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_WISHLIST)
    const data = raw ? JSON.parse(raw) : []
    if (!Array.isArray(data)) return []
    if (data.length && typeof data[0] !== 'object') return []
    return data
  } catch {
    return []
  }
}

const WISHLIST_PAGE_LIMIT = 50
const WISHLIST_MAX_PAGES = 40

/** Fetch every wishlist page so badge count and page list stay in sync. */
async function fetchAllWishlistItems(pincode) {
  let page = 1
  let totalPages = 1
  const allItems = []
  const deliveryByKey = new Map()

  while (page <= totalPages && page <= WISHLIST_MAX_PAGES) {
    const params = { page, limit: WISHLIST_PAGE_LIMIT }
    if (pincode) params.pincode = String(pincode)
    const res = await wishlistService.getItems(params)
    const data = res?.data?.data ?? res?.data
    const items = data?.items ?? (Array.isArray(data) ? data : [])
    const deliveries = Array.isArray(data?.deliveries) ? data.deliveries : []
    allItems.push(...items)
    for (const d of deliveries) {
      const key = String(d?.itemId ?? d?.id ?? d?._id ?? deliveryByKey.size)
      if (!deliveryByKey.has(key)) deliveryByKey.set(key, d)
    }
    const pagination = data?.pagination ?? {}
    const reportedTotalPages = Number(
      pagination.totalPages ?? pagination.pages ?? pagination.pageCount ?? 0,
    )
    const reportedTotal = Number(
      pagination.total ?? pagination.totalItems ?? pagination.totalCount ?? 0,
    )
    if (reportedTotalPages > 0) {
      totalPages = reportedTotalPages
    } else if (reportedTotal > 0) {
      totalPages = Math.max(1, Math.ceil(reportedTotal / WISHLIST_PAGE_LIMIT))
    } else if (items.length < WISHLIST_PAGE_LIMIT) {
      break
    } else {
      totalPages = page + 1
    }
    if (reportedTotal > 0 && allItems.length >= reportedTotal) break
    page += 1
  }

  return {
    items: allItems,
    deliveries: Array.from(deliveryByKey.values()),
  }
}

/** True while guest cart/wishlist exists in localStorage but post-login merge has not finished for this token. */
function isGuestMergePending(token) {
  if (!token) return false
  try {
    const mergeKey = `khush_guest_merged_${token.slice(-24)}`
    const mergeDone = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(mergeKey)
    const guestPending = loadCart().length > 0 || loadWishlist().length > 0
    return Boolean(guestPending && !mergeDone)
  } catch {
    return false
  }
}

/** Format a delivery option from API for display (e.g. "1 day delivery - ₹50") */
function formatDeliveryOption(d) {
  if (!d) return '—'
  const type = d.deliveryType === '90_MIN' ? '90 min' : d.deliveryType === 'ONE_DAY' ? '1 day' : d.deliveryType === 'NORMAL' ? 'Standard' : d.deliveryType || 'Delivery'
  const charge = d.deliveryCharge != null ? `₹${Number(d.deliveryCharge)}` : ''
  return charge ? `${type} - ${charge}` : type
}

function mapWishlistItem(item, deliveryOptions = []) {
  const id = item?.itemId?._id ?? item?.itemId ?? item?._id
  const name = item?.itemId?.name ?? item?.name ?? ''
  const shortDescription = item?.itemId?.shortDescription ?? item?.shortDescription ?? ''
  const firstVariant = item?.itemId?.variants?.[0] ?? item?.variants?.[0]
  const imageUrl = firstVariant?.images?.[0]?.url ?? item?.itemId?.thumbnail ?? item?.imageUrl ?? ''
  const discountedPrice = item?.itemId?.discountedPrice ?? item?.discountedPrice
  const originalPriceNum = item?.itemId?.price ?? item?.price ?? 0
  const priceNum = discountedPrice ?? originalPriceNum ?? 0
  const priceStr = typeof priceNum === 'number' ? `₹${Number(priceNum).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` : (item?.price ?? '')
  const originalPriceStr = discountedPrice != null && originalPriceNum != null && Number(originalPriceNum) > Number(discountedPrice)
    ? `₹${Number(originalPriceNum).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
    : undefined
  const deliveryFromItem = item?.itemId?.deliveryType ?? item?.deliveryType
  let deliveryText = '—'
  if (deliveryFromItem === '90_MIN') deliveryText = '90 min'
  else if (deliveryFromItem === 'ONE_DAY') deliveryText = '1 day'
  else if (deliveryFromItem) deliveryText = String(deliveryFromItem)
  else if (deliveryOptions?.length > 0) deliveryText = formatDeliveryOption(deliveryOptions[0])
  const availableQuantity = item?.availableQuantity ?? item?.itemId?.availableQuantity
  return {
    id,
    title: name || 'Product',
    shortDescription,
    description: shortDescription,
    stock: availableQuantity,
    inStock: item?.inStock ?? item?.itemId?.inStock,
    price: priceStr,
    originalPrice: originalPriceStr,
    image: imageUrl,
    hoverImage: firstVariant?.images?.[1]?.url ?? imageUrl,
    delivery: deliveryText,
    rating: 4,
    bindOffer: item?.itemId?.bindOffer ?? item?.bindOffer ?? null,
  }
}

function emitWishlistAnalytics(eventType, productLike) {
  if (!eventType) return
  const id = productLike?.id ?? productLike?._id
  const numericPrice =
    typeof productLike?.price === 'number'
      ? productLike.price
      : Number(String(productLike?.price ?? '').replace(/[^\d.]/g, ''))
  trackEvent({
    eventType,
    itemId: id != null ? String(id) : undefined,
    price: Number.isFinite(numericPrice) ? numericPrice : undefined,
    currency: 'INR',
  })
}

export function CartWishlistProvider({ children }) {
  const { isAuthenticated, token } = useAuth()
  const pincode = useSelector((s) => s?.location?.pincode) ?? null
  const [cart, setCart] = useState(loadCart)
  const [wishlist, setWishlist] = useState(loadWishlist)
  const [wishlistIds, setWishlistIds] = useState([])
  const [wishlistDeliveries, setWishlistDeliveries] = useState([])
  const [cartCountFromApi, setCartCountFromApi] = useState(0)
  const [wishlistLoading, setWishlistLoading] = useState(false)
  const [cartLoading, setCartLoading] = useState(false)

  useEffect(() => {
    if (isAuthenticated) return
    try {
      localStorage.setItem(STORAGE_KEY_CART, JSON.stringify(cart))
    } catch {}
  }, [cart, isAuthenticated])

  useEffect(() => {
    if (isAuthenticated) return
    try {
      localStorage.setItem(STORAGE_KEY_WISHLIST, JSON.stringify(wishlist))
    } catch {}
  }, [wishlist, isAuthenticated])

  useEffect(() => {
    if (!isAuthenticated) {
      setWishlistIds([])
      setWishlistDeliveries([])
      setCartCountFromApi(0)
      setCart(loadCart())
      setWishlist(loadWishlist())
      return
    }
    if (isGuestMergePending(token)) {
      return
    }
    setWishlistLoading(true)
    Promise.all([
      wishlistService.getIds().then((res) => {
        const data = res?.data?.data ?? res?.data
        const ids = Array.isArray(data) ? data : (data?.ids ?? data?.itemIds ?? [])
        const idList = ids.map((x) => x?.itemId ?? x?.id ?? x).filter(Boolean)
        setWishlistIds(idList)
        return idList
      }).catch(() => setWishlistIds([])),
      fetchAllWishlistItems(pincode).then(({ items, deliveries }) => {
        setWishlistDeliveries(deliveries)
        setWishlist(items.map((it) => mapWishlistItem(it, deliveries)))
      }).catch(() => {
        setWishlistDeliveries([])
        setWishlist([])
      }),
    ]).finally(() => setWishlistLoading(false))
  }, [isAuthenticated, pincode, token])

  const refetchCart = useCallback((params = {}) => {
    if (!isAuthenticated) return Promise.resolve()
    setCartLoading(true)
    const query = { limit: 100, ...params }
    if (pincode) query.pincode = String(pincode)
    return cartService.my(query).then((res) => {
      const data = res?.data?.data ?? res?.data
      const items = data?.items ?? []
      /** Badge = number of cart lines, not sum of quantities */
      setCartCountFromApi(items.length)
      const mapped = items.map((i) => {
        const id = i?.itemId?._id ?? i?.itemId ?? i?.productId
        const sku = i?.variant?.sku ?? i?.sku
        const name = i?.itemId?.name ?? i?.name ?? ''
        const price = i?.itemId?.discountedPrice ?? i?.discountedPrice ?? 0
        const imageUrl = i?.variant?.imageUrl ?? i?.itemId?.variants?.[0]?.images?.[0]?.url ?? i?.itemId?.thumbnail ?? ''
        return {
          id,
          sku,
          title: name || 'Product',
          price: typeof price === 'number' ? `₹${price.toFixed(2)}` : '₹0',
          image: imageUrl,
          quantity: Number(i?.quantity) || 1,
        }
      })
      setCart(mapped)
    }).catch(() => {
      setCartCountFromApi(0)
      setCart([])
    }).finally(() => {
      setCartLoading(false)
    })
  }, [isAuthenticated, pincode])

  useEffect(() => {
    if (!isAuthenticated) return
    if (isGuestMergePending(token)) {
      return
    }
    refetchCart()
  }, [isAuthenticated, refetchCart, token])

  /** Build backend cart add payload: { itemId, variant: { color, size, sku, imageUrl }, quantity, pincode? } */
  const buildCartPayload = useCallback(async (product, pincode = null) => {
    const itemId = product?.id ?? product?._id
    if (!itemId) return null
    const contentId = product?.contentId || product?.content_id || null
    // Never guess a size: without the customer's chosen SKU there is nothing to add.
    // (This used to fall back to the first in-stock size, which put XS into carts.)
    if (!product?.variant || !product?.sku) return null
    const rawImg = product.variant.imageUrl ?? product.image ?? ''
    // Encode spaces so URL passes backend isURL() validation (e.g. "Couple Collection" -> "Couple%20Collection")
    const imageUrl = (rawImg || 'https://placehold.co/400').replace(/ /g, '%20')
    return {
      itemId,
      ...(contentId ? { contentId: String(contentId) } : {}),
      variant: {
        color: product.variant.color ?? product.color ?? 'Default',
        size: product.variant.size ?? product.size ?? 'One Size',
        sku: product.sku,
        imageUrl,
      },
      quantity: Math.max(1, Number(product.quantity) || 1),
      ...(pincode ? { pincode } : {}),
    }
  }, [])

  /** After login, copy guest cart/wishlist from localStorage into the user account, then refresh. Runs once per token (sessionStorage). */
  useEffect(() => {
    if (!isAuthenticated || !token) return
    const mergeKey = `khush_guest_merged_${token.slice(-24)}`
    const markMerged = () => {
      try {
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(mergeKey, '1')
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(STORAGE_KEY_CART)
          localStorage.removeItem(STORAGE_KEY_WISHLIST)
        }
      } catch {}
    }
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(mergeKey)) return
    } catch {
      return
    }

    const guestCart = loadCart()
    const guestWishlist = loadWishlist()
    if (!guestCart.length && !guestWishlist.length) {
      markMerged()
      return
    }

    let cancelled = false
    const reloadWishlistAfterMerge = async () => {
      setWishlistLoading(true)
      try {
        await Promise.all([
          wishlistService.getIds().then((res) => {
            const d = res?.data?.data ?? res?.data
            const ids = Array.isArray(d) ? d : (d?.ids ?? d?.itemIds ?? [])
            const idList = ids.map((x) => x?.itemId ?? x?.id ?? x).filter(Boolean)
            setWishlistIds(idList)
          }),
          fetchAllWishlistItems(pincode).then(({ items, deliveries }) => {
            setWishlistDeliveries(deliveries)
            setWishlist(items.map((it) => mapWishlistItem(it, deliveries)))
          }),
        ])
      } catch (_) {
      } finally {
        setWishlistLoading(false)
      }
    }

    ;(async () => {
      try {
        const query = { limit: 100 }
        if (pincode) query.pincode = String(pincode)
        let cartRes
        try {
          cartRes = await cartService.my(query)
        } catch {
          if (!cancelled) {
            await refetchCart().catch(() => {})
            await reloadWishlistAfterMerge()
            markMerged()
          }
          return
        }
        if (cancelled) return
        const data = cartRes?.data?.data ?? cartRes?.data
        const serverItems = data?.items ?? []
        // Match by SKU (one line per size), so an M already in the account doesn't block an L.
        const serverSkus = new Set(
          serverItems
            .map((i) => i?.variant?.sku ?? i?.sku)
            .filter(Boolean)
            .map(String)
        )

        // Lines saved before sizes were stored have no SKU. Never guess a size for them:
        // move them to the wishlist instead so the customer can pick a size again.
        const sizelessIds = []
        for (const line of guestCart) {
          const id = line?.id
          if (id == null) continue
          const sku = line?.sku ?? line?.variant?.sku
          if (!sku) {
            sizelessIds.push(id)
            continue
          }
          if (serverSkus.has(String(sku))) continue
          const payload = await buildCartPayload({ ...line, id, sku }, pincode)
          if (!payload) continue
          try {
            await cartService.add(payload)
            serverSkus.add(String(sku))
          } catch (_) {}
          if (cancelled) return
        }

        let idsRes
        try {
          idsRes = await wishlistService.getIds()
        } catch {
          idsRes = null
        }
        if (cancelled) return
        const idsData = idsRes?.data?.data ?? idsRes?.data
        const rawIds = Array.isArray(idsData) ? idsData : (idsData?.ids ?? idsData?.itemIds ?? [])
        const serverWishIds = new Set(
          rawIds.map((x) => String(typeof x === 'object' ? (x?.itemId ?? x?.id ?? x) : x)).filter(Boolean)
        )

        const toWishlist = [...guestWishlist, ...sizelessIds.map((id) => ({ id }))]
        for (const w of toWishlist) {
          const wid = w?.id
          if (wid == null) continue
          const ws = String(wid)
          if (serverWishIds.has(ws)) continue
          try {
            await wishlistService.toggle({ itemId: wid })
            serverWishIds.add(ws)
          } catch (_) {}
          if (cancelled) return
        }

        await refetchCart()
        if (cancelled) return

        await reloadWishlistAfterMerge()

        if (!cancelled) markMerged()
      } catch (_) {
        if (!cancelled) {
          try {
            await refetchCart()
          } catch {}
          await reloadWishlistAfterMerge()
          markMerged()
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [isAuthenticated, token, pincode, buildCartPayload, refetchCart])

  const addToCart = useCallback(
    async (product, pincodeParam = null) => {
      const pin = pincodeParam ?? pincode
      const { id, title, price, image, delivery, rating } = product ?? {}
      const sku = product?.sku ?? product?.variant?.sku
      // Safety net: never add without the size the customer chose.
      if (!sku || !product?.variant) {
        return { success: false, message: 'Please select a size.' }
      }
      if (isAuthenticated) {
        const payload = await buildCartPayload({ ...product, sku }, pin)
        if (!payload) {
          return { success: false, message: 'Could not add this item to cart.' }
        }
        if (payload.contentId) {
          console.log('[Community cart/add]', {
            itemId: payload.itemId,
            contentId: payload.contentId,
            quantity: payload.quantity,
            variant: payload.variant,
            full: payload,
          })
        }
        try {
          await cartService.add(payload)
          await refetchCart()
          return { success: true }
        } catch (err) {
          const message = err?.response?.data?.message || err?.message || 'Could not add to cart.'
          return { success: false, message }
        }
      }
      const qty = Math.max(1, Number(product?.quantity) || 1)
      // Guest cart: keep the chosen size, color and SKU; each size is its own line.
      const line = {
        id,
        sku: String(sku),
        variant: {
          color: product.variant.color ?? product.color ?? '',
          size: product.variant.size ?? product.size ?? '',
          sku: String(sku),
          imageUrl: product.variant.imageUrl ?? image ?? '',
        },
        ...(product?.contentId ? { contentId: String(product.contentId) } : {}),
        title,
        price,
        image,
        delivery,
        rating,
        quantity: qty,
      }
      const key = guestCartLineKey(line)
      setCart((prev) => {
        const existing = prev.find((item) => guestCartLineKey(item) === key)
        if (existing) {
          return prev.map((item) =>
            guestCartLineKey(item) === key ? { ...item, quantity: (item.quantity || 1) + qty } : item
          )
        }
        return [...prev, line]
      })
      return { success: true }
    },
    [isAuthenticated, pincode, buildCartPayload, refetchCart]
  )

  const overrideContentId = useCallback(
    async ({ itemId, contentId, sku }) => {
      if (!isAuthenticated) {
        if (import.meta.env.DEV) {
          console.log('🔥 [DEV] overrideContentId skipped (user not authenticated):', {
            itemId,
            contentId,
            sku,
          })
        }
        return { success: false, message: 'User not authenticated' }
      }
      if (!itemId || !contentId) {
        if (import.meta.env.DEV) {
          console.warn('🔥 [DEV] overrideContentId missing itemId or contentId:', {
            itemId,
            contentId,
            sku,
          })
        }
        return { success: false, message: 'Missing itemId or contentId' }
      }

      const body = {
        itemId: String(itemId),
        contentId: String(contentId),
        ...(sku ? { sku: String(sku) } : {}),
      }

      if (import.meta.env.DEV) {
        console.log('🔥 [DEV] [Community cart/override-content-id] Calling with body:', body)
      }

      try {
        const res = await cartService.overrideContentId(body)
        const data = res?.data?.data ?? res?.data
        if (import.meta.env.DEV) {
          console.log('🔥 [DEV] [Community cart/override-content-id] Success:', data)
        }
        refetchCart().catch(() => {})
        return { success: true, data }
      } catch (err) {
        if (import.meta.env.DEV) {
          console.error(
            '🔥 [DEV] [Community cart/override-content-id] Failed:',
            err?.response?.data || err?.message
          )
        }
        return {
          success: false,
          message: err?.response?.data?.message || err?.message || 'Could not override content id',
        }
      }
    },
    [isAuthenticated, refetchCart]
  )

  const removeFromCart = useCallback(
    async (productIdOrSku) => {
      if (isAuthenticated) {
        const item = cart.find((c) => c.id === productIdOrSku || c.sku === productIdOrSku)
        const sku = item?.sku ?? productIdOrSku
        if (!sku) return
        try {
          await cartService.remove(sku)
          refetchCart()
        } catch {}
        return
      }
      setCart((prev) => prev.filter((item) => item.id !== productIdOrSku && item.sku !== productIdOrSku))
    },
    [isAuthenticated, cart, refetchCart]
  )

  /** lineKey = guestCartLineKey(line): the SKU, so only that size changes. */
  const incrementGuestCartItem = useCallback((lineKey) => {
    if (!lineKey) return
    setCart((prev) =>
      prev.map((item) =>
        guestCartLineKey(item) === String(lineKey)
          ? { ...item, quantity: (item.quantity || 1) + 1 }
          : item
      )
    )
  }, [])

  const decrementGuestCartItem = useCallback((lineKey) => {
    if (!lineKey) return
    setCart((prev) =>
      prev.flatMap((item) => {
        if (guestCartLineKey(item) !== String(lineKey)) return [item]
        const next = (item.quantity || 1) - 1
        return next < 1 ? [] : [{ ...item, quantity: next }]
      })
    )
  }, [])

  const addToWishlist = useCallback(
    async (product) => {
      const id = product?.id ?? product?._id
      const { title, price, originalPrice, image, hoverImage, delivery, rating, shortDescription } = product ?? {}
      if (isAuthenticated) {
        if (wishlistIds.some((wid) => String(wid) === String(id))) return
        try {
          await wishlistService.toggle({ itemId: id })
          const [idsRes, { items, deliveries }] = await Promise.all([
            wishlistService.getIds(),
            fetchAllWishlistItems(pincode),
          ])
          const idsData = idsRes?.data?.data ?? idsRes?.data
          const idList = (Array.isArray(idsData) ? idsData : (idsData?.ids ?? idsData?.itemIds ?? [])).map((x) => (typeof x === 'object' ? (x?.itemId ?? x?.id ?? x) : x)).filter(Boolean)
          setWishlistIds(idList)
          setWishlistDeliveries(deliveries)
          setWishlist(items.map((it) => mapWishlistItem(it, deliveries)))
          emitWishlistAnalytics('wishlist_add', product)
        } catch (_) {}
        return
      }
      setWishlist((prev) => {
        if (prev.some((item) => item.id === id)) return prev
        return [...prev, { id, title, price, originalPrice, image, hoverImage, delivery, rating, shortDescription }]
      })
      emitWishlistAnalytics('wishlist_add', product)
    },
    [isAuthenticated, wishlistIds, pincode]
  )

  const removeFromWishlist = useCallback(
    async (productId) => {
      if (isAuthenticated) {
        try {
          await wishlistService.toggle({ itemId: productId })
          const [idsRes, { items, deliveries }] = await Promise.all([
            wishlistService.getIds(),
            fetchAllWishlistItems(pincode),
          ])
          const idsData = idsRes?.data?.data ?? idsRes?.data
          const idList = (Array.isArray(idsData) ? idsData : (idsData?.ids ?? idsData?.itemIds ?? [])).map((x) => x?.itemId ?? x?.id ?? x).filter(Boolean)
          setWishlistIds(idList)
          setWishlistDeliveries(deliveries)
          setWishlist(items.map((it) => mapWishlistItem(it, deliveries)))
          emitWishlistAnalytics('wishlist_remove', { id: productId })
        } catch {}
        return
      }
      setWishlist((prev) => prev.filter((item) => item.id !== productId))
      emitWishlistAnalytics('wishlist_remove', { id: productId })
    },
    [isAuthenticated, pincode]
  )

  const toggleWishlist = useCallback(async (product) => {
    const id = typeof product === 'object' ? product?.id : product
    if (!id) return
    const wasInWishlist = isAuthenticated
      ? wishlistIds.some((wid) => String(wid) === String(id))
      : wishlist.some((item) => String(item.id) === String(id))
    const eventType = wasInWishlist ? 'wishlist_remove' : 'wishlist_add'
    if (isAuthenticated) {
      try {
        await wishlistService.toggle({ itemId: id })
        const res = await wishlistService.getIds()
        const data = res?.data?.data ?? res?.data
        const ids = Array.isArray(data) ? data : (data?.ids ?? data?.itemIds ?? [])
        const idList = ids.map((x) => x?.itemId ?? x?.id ?? x).filter(Boolean)
        setWishlistIds(idList)
        const { items, deliveries } = await fetchAllWishlistItems(pincode)
        setWishlistDeliveries(deliveries)
        setWishlist(items.map((it) => mapWishlistItem(it, deliveries)))
        emitWishlistAnalytics(eventType, typeof product === 'object' ? product : { id })
      } catch {}
      return
    }
    setWishlist((prev) => {
      const targetId = String(id)
      const inList = prev.some((item) => String(item.id) === targetId)
      if (inList) return prev.filter((item) => String(item.id) !== targetId)
      const { title, price, originalPrice, image, hoverImage, delivery, rating, shortDescription } = typeof product === 'object' ? product : {}
      if (typeof product !== 'object' || !title) return prev
      return [...prev, { id, title, price, originalPrice, image, hoverImage, delivery, rating, shortDescription }]
    })
    emitWishlistAnalytics(eventType, typeof product === 'object' ? product : { id })
  }, [isAuthenticated, pincode, wishlistIds, wishlist])

  const clearWishlist = useCallback(async () => {
    if (isAuthenticated) {
      setWishlistLoading(true)
      try {
        const currentIds = [...wishlistIds]
        await Promise.allSettled(
          currentIds.map((id) => wishlistService.toggle({ itemId: id }))
        )
        setWishlistIds([])
        setWishlistDeliveries([])
        setWishlist([])
        try {
          localStorage.removeItem(STORAGE_KEY_WISHLIST)
        } catch {}
      } catch (_) {
      } finally {
        setWishlistLoading(false)
      }
      return
    }
    setWishlist([])
    setWishlistIds([])
    try {
      localStorage.removeItem(STORAGE_KEY_WISHLIST)
    } catch {}
  }, [isAuthenticated, wishlistIds])

  const isInWishlist = useCallback(
    (productId) => {
      if (isAuthenticated) return wishlistIds.some((wid) => String(wid) === String(productId))
      return wishlist.some((item) => String(item.id) === String(productId))
    },
    [isAuthenticated, wishlistIds, wishlist]
  )

  const effectiveCartCount = isAuthenticated
    ? cartCountFromApi
    : cart.length
  const effectiveWishlistCount = isAuthenticated ? wishlistIds.length : wishlist.length

  const value = useMemo(
    () => ({
      cart,
      wishlist,
      wishlistDeliveries,
      cartCount: effectiveCartCount,
      wishlistCount: effectiveWishlistCount,
      wishlistLoading,
      cartLoading,
      addToCart,
      removeFromCart,
      incrementGuestCartItem,
      decrementGuestCartItem,
      addToWishlist,
      removeFromWishlist,
      toggleWishlist,
      clearWishlist,
      isInWishlist,
      refetchCart,
      overrideContentId,
    }),
    [
      cart,
      wishlist,
      wishlistDeliveries,
      effectiveCartCount,
      effectiveWishlistCount,
      wishlistLoading,
      cartLoading,
      addToCart,
      removeFromCart,
      incrementGuestCartItem,
      decrementGuestCartItem,
      addToWishlist,
      removeFromWishlist,
      toggleWishlist,
      clearWishlist,
      isInWishlist,
      refetchCart,
      overrideContentId,
    ]
  )

  return (
    <CartWishlistContext.Provider value={value}>
      {children}
    </CartWishlistContext.Provider>
  )
}

export function useCartWishlist() {
  const ctx = useContext(CartWishlistContext)
  if (!ctx) throw new Error('useCartWishlist must be used within CartWishlistProvider')
  return ctx
}
