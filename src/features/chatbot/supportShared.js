export const ISSUE_TYPES = [
  { value: 'ORDER_ISSUE', label: 'Order issue' },
  { value: 'DELIVERY', label: 'Delivery' },
  { value: 'RETURN', label: 'Return' },
  { value: 'EXCHANGE', label: 'Exchange' },
  { value: 'SIZE_ISSUE', label: 'Size issue' },
  { value: 'PAYMENT', label: 'Payment' },
  { value: 'OTHER', label: 'Other' },
]

export const ORDER_LINKED_ISSUES = new Set([
  'ORDER_ISSUE',
  'DELIVERY',
  'RETURN',
  'EXCHANGE',
  'SIZE_ISSUE',
])

export const ACTIVE_STATUSES = new Set(['BOT', 'OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED'])

/** Still being worked on (a resolved chat can be reopened by writing in it, but is done). */
export const isLiveChat = (t) =>
  ['BOT', 'OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_CUSTOMER'].includes(String(t?.status || '').toUpperCase())

/** Short, customer-friendly state for the "My chats" list. */
export const CHAT_STATE = {
  BOT: 'Assistant',
  OPEN: 'Waiting for our team',
  ASSIGNED: 'With our team',
  IN_PROGRESS: 'With our team',
  WAITING_CUSTOMER: 'Needs your reply',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
}

export const MAX_CHAT_IMAGES = 5
export const MAX_CHAT_VIDEOS = 2

const ALLOWED_MIME =
  /^(image\/(jpeg|jpg|png|gif|webp)|video\/(mp4|webm|quicktime|x-msvideo))$/i
const ALLOWED_EXT = /\.(jpe?g|png|gif|webp|mp4|webm|mov|m4v)$/i

export function isAllowedChatMediaFile(file) {
  if (!file || typeof file !== 'object') return false
  const base = (file.type || '').split(';')[0].trim()
  if (base && ALLOWED_MIME.test(base)) return true
  if (!file.type && typeof file.name === 'string' && ALLOWED_EXT.test(file.name)) return true
  return false
}

export function isVideoFile(file) {
  if (!file) return false
  if (file.type && file.type.startsWith('video/')) return true
  return /\.(mp4|webm|mov|m4v)$/i.test(file.name || '')
}

export function splitFilesByKind(files) {
  const images = []
  const videos = []
  for (const file of files || []) {
    if (!file || !isAllowedChatMediaFile(file)) continue
    if (isVideoFile(file)) videos.push(file)
    else images.push(file)
  }
  return { images, videos }
}

export function revokeObjectUrls(items) {
  for (const item of items || []) {
    try {
      if (item?.url) URL.revokeObjectURL(item.url)
    } catch {
      /* ignore */
    }
  }
}

export function formatChatTime(value) {
  if (!value) return ''
  try {
    return new Date(value).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
}

export function statusLabel(status) {
  return String(status || '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

/** Rating buttons look like "__rate_4__". */
export const RATE_VALUE = /^__rate_([1-5])__$/

/**
 * Header line for the customer's chat: who is on the other side right now.
 * @returns {{ label: string, dot: string }}
 */
export function conversationState(ticket, agentName) {
  const status = String(ticket?.status || '').toUpperCase()
  switch (status) {
    case 'BOT':
      return { label: 'AI assistant · replies instantly', dot: 'bg-sky-400' }
    case 'OPEN': {
      const pos = Number(ticket?.queuePosition)
      return {
        label: pos > 0 ? `Waiting for an agent · #${pos} in queue` : 'Waiting for an agent',
        dot: 'bg-amber-400',
      }
    }
    case 'ASSIGNED':
    case 'IN_PROGRESS':
      return { label: `${agentName || 'Support agent'} is helping you`, dot: 'bg-emerald-500' }
    case 'WAITING_CUSTOMER':
      return { label: `${agentName || 'Support agent'} is waiting for your reply`, dot: 'bg-emerald-500' }
    case 'RESOLVED':
      return { label: 'Resolved · write again if you need more help', dot: 'bg-zinc-400' }
    case 'CLOSED':
      return { label: 'Closed', dot: 'bg-zinc-500' }
    default:
      return { label: 'Help center', dot: 'bg-zinc-400' }
  }
}

/** Agent name from the "Asha has joined the chat" system line, newest first. */
export function agentNameFromMessages(messages = []) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (String(m?.senderType || '').toUpperCase() !== 'SYSTEM') continue
    const hit = /^(.+?) has joined the chat/i.exec(String(m.message || ''))
    if (hit) return hit[1].trim()
  }
  return null
}

/** Merge message lists by _id, oldest first. */
export function mergeMessages(current = [], incoming = []) {
  const map = new Map()
  for (const m of [...current, ...incoming]) {
    if (!m?._id) continue
    map.set(String(m._id), { ...(map.get(String(m._id)) || {}), ...m })
  }
  return [...map.values()].sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime()
    const tb = new Date(b.createdAt || 0).getTime()
    return ta - tb || String(a._id).localeCompare(String(b._id))
  })
}
