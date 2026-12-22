import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { appNavigate } from '../../app/routes/appNavigate'
import { useAuth } from '../../app/context/AuthContext'
import { supportTicketService } from '../../services/supportTicket.service.js'
import botAvatar from '../../assets/temporary/Avatar.svg'
import {
  CHAT_STATE,
  MAX_CHAT_IMAGES,
  MAX_CHAT_VIDEOS,
  RATE_VALUE,
  conversationState,
  formatChatTime,
  isAllowedChatMediaFile,
  isLiveChat,
  isVideoFile,
  revokeObjectUrls,
} from './supportShared'
import {
  AttachIcon,
  MediaPreviewStrip,
  MessageMedia,
  SendIcon,
  TicketMediaBlock,
  collectMessageMedia,
} from './SupportChatMedia'
import { useSupportConversation } from './useSupportConversation'

const INTRO =
  'Hi! I’m the Khush assistant. Ask about an order, a return or exchange, or a refund, and I’ll sort it out.'
const INTRO_NEW = 'What’s the new issue? Your other chats stay open.'

/** Starter chips before a conversation exists (the AI understands these texts). */
const STARTERS = [
  { label: 'Where is my order?', value: 'Where is my order?' },
  { label: 'Return / exchange', value: 'I want to return or exchange' },
  { label: 'Refund status', value: 'Refund status' },
]

const draftKey = (ticketId) => `khush-support-draft:${ticketId || 'new'}`

function readDraft(ticketId) {
  try {
    return sessionStorage.getItem(draftKey(ticketId)) || ''
  } catch {
    return ''
  }
}

function writeDraft(ticketId, text) {
  try {
    if (text) sessionStorage.setItem(draftKey(ticketId), text)
    else sessionStorage.removeItem(draftKey(ticketId))
  } catch {
    /* storage unavailable */
  }
}

const upper = (v) => String(v || '').toUpperCase()

function Stars({ value = 0, onPick, disabled }) {
  const [hover, setHover] = useState(0)
  const shown = hover || value
  return (
    <div className="flex items-center gap-1" onMouseLeave={() => setHover(0)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          disabled={disabled}
          onMouseEnter={() => setHover(n)}
          onClick={() => onPick?.(n)}
          className={`text-2xl leading-none transition ${n <= shown ? 'text-amber-400' : 'text-zinc-300'} disabled:cursor-default`}
          aria-label={`${n} star${n > 1 ? 's' : ''}`}
        >
          ★
        </button>
      ))}
    </div>
  )
}

function OptionButtons({ options, disabled, onPick }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {options.map((o, i) => (
        <button
          key={`${o.value || o.url || o.label}-${i}`}
          type="button"
          disabled={disabled}
          onClick={() => onPick(o)}
          className="rounded-full border border-black bg-white px-3 py-1.5 text-xs font-semibold text-black transition hover:bg-black hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          {o.label}
          {o.url ? ' →' : ''}
        </button>
      ))}
    </div>
  )
}

function MessageBubble({ m, activeOptions, ticket, busy, onOption, onRate }) {
  const sender = upper(m.senderType)
  const isUser = sender === 'USER'
  const isSystem = sender === 'SYSTEM'
  const isBot = sender === 'BOT'
  const { images, videos } = collectMessageMedia(m)
  const hasMedia = images.length > 0 || videos.length > 0
  const showText = m.message && (!hasMedia || m.message !== '(media)')
  const options = Array.isArray(m.options) ? m.options : []
  const rateOptions = options.length > 0 && options.every((o) => RATE_VALUE.test(String(o.value || '')))
  const rated = Number(ticket?.csat?.rating) || 0

  if (isSystem && !options.length) {
    return (
      <div className="flex justify-center">
        <p className="rounded-full bg-zinc-100 px-3 py-1 text-center text-[11px] text-zinc-500">{m.message}</p>
      </div>
    )
  }

  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[88%] ${isUser ? '' : 'space-y-1'}`}>
        {isBot ? <p className="pl-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Khush assistant</p> : null}
        <div
          className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
            isUser ? 'rounded-br-md bg-black text-white' : 'rounded-bl-md bg-zinc-100 text-zinc-900'
          }`}
        >
          {showText ? <p className="whitespace-pre-wrap">{m.message}</p> : null}
          <MessageMedia message={m} />
          {rateOptions ? (
            <div className="mt-2">
              {rated ? (
                <p className="text-xs text-zinc-600">Thanks — you rated us {rated}/5.</p>
              ) : (
                <Stars value={0} disabled={busy} onPick={onRate} />
              )}
            </div>
          ) : options.length && activeOptions ? (
            <OptionButtons options={options} disabled={busy} onPick={onOption} />
          ) : null}
          <p className={`mt-1 text-[10px] ${isUser ? 'text-white/70' : 'text-zinc-500'}`}>{formatChatTime(m.createdAt)}</p>
        </div>
      </div>
    </div>
  )
}

export default function SupportChat({ variant = 'modal', open = true, onClose, initialContext = null }) {
  const { isAuthenticated, authChecked, openAuthModal } = useAuth()
  const navigate = appNavigate
  const isModal = variant === 'modal'
  const enabled = authChecked && isAuthenticated && (!isModal || open)

  const convo = useSupportConversation({ enabled })
  const { ticket, messages, hasOlder, loading, loadingOlder, sending, error, setError, agentName, chats, others, unreadElsewhere } = convo

  const [view, setView] = useState('chat') // chat | list | past
  const [pastLoading, setPastLoading] = useState(false)
  const [pastTicket, setPastTicket] = useState(null)
  const [pastMessages, setPastMessages] = useState([])
  const [context, setContext] = useState(null)
  const [input, setInput] = useState('')
  /** @type {{ file: File, url: string, kind: 'image' | 'video' }[]} */
  const [pendingMedia, setPendingMedia] = useState([])
  const [attachMenuOpen, setAttachMenuOpen] = useState(false)

  const scrollRef = useRef(null)
  const imageInputRef = useRef(null)
  const videoInputRef = useRef(null)
  const pendingMediaRef = useRef(pendingMedia)
  const keepScrollRef = useRef(null)
  const ticketId = ticket?._id ? String(ticket._id) : null

  // Order context from "Chat with us" on an order page; shown as a chip until dismissed or used.
  useEffect(() => {
    if (!open && isModal) return
    setContext(initialContext || null)
    setView('chat')
  }, [initialContext, open, isModal])

  // Opened from another order than the chat on screen: use that order's chat, or start one.
  const routedContextRef = useRef(null)
  useEffect(() => {
    if (!context || !ticket || loading || routedContextRef.current === context) return
    routedContextRef.current = context
    const code = context.orderCode || context.orderId
    if (!code || !ticket.orderCode || String(ticket.orderCode) === String(code)) return
    convo
      .loadChats()
      .catch(() => [])
      .then((rows) => {
        const match = rows.find((c) => isLiveChat(c) && String(c.orderCode) === String(code))
        if (match) convo.openConversation(match._id)
        else convo.startNew()
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context, ticket, loading])

  // Draft per conversation survives closing the widget.
  useEffect(() => {
    setInput(readDraft(ticketId))
  }, [ticketId])

  useEffect(() => {
    pendingMediaRef.current = pendingMedia
  }, [pendingMedia])

  useEffect(() => () => revokeObjectUrls(pendingMediaRef.current), [])

  // Stick to the bottom on new messages; keep position when older ones are prepended.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (keepScrollRef.current != null) {
      el.scrollTop = el.scrollHeight - keepScrollRef.current
      keepScrollRef.current = null
      return
    }
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [messages, sending, pendingMedia, view, pastMessages])

  const status = upper(ticket?.status)
  const state = conversationState(ticket, agentName)
  const isClosed = status === 'CLOSED'
  // The assistant also answers while the customer waits in the queue, in chats it started.
  const withAssistant = !ticket || status === 'BOT' || (status === 'OPEN' && Number(ticket.ai?.turns) > 0)

  // Buttons work only on the newest message that has them, and only until the customer answers.
  const activeOptionsId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]
      if (upper(m.senderType) === 'USER') return null
      if (Array.isArray(m.options) && m.options.length) return String(m._id)
    }
    return null
  }, [messages])

  // Open chats first, then the latest.
  const sortedChats = useMemo(() => {
    const at = (t) => new Date(t.lastMessageAt || t.updatedAt || t.createdAt || 0).getTime()
    return [...chats].sort((a, b) => Number(isLiveChat(b)) - Number(isLiveChat(a)) || at(b) - at(a))
  }, [chats])

  const canSend = (input.trim().length > 0 || pendingMedia.length > 0) && !sending

  const onInput = (text) => {
    setInput(text)
    writeDraft(ticketId, text)
  }

  const contextPayload = context
    ? {
        orderId: context.orderCode && context.orderCode !== '—' ? context.orderCode : context.orderId,
        itemId: context.itemId,
        sku: context.sku,
        issueType: context.issueType,
      }
    : null

  const sendText = async (text, { images = [], videos = [] } = {}) => {
    const ok = await convo.send({ text, images, videos, context: contextPayload })
    if (ok && context) setContext(null)
    return ok
  }

  const handleSend = async (e) => {
    e?.preventDefault?.()
    const text = input.trim()
    const images = pendingMedia.filter((m) => m.kind === 'image').map((m) => m.file)
    const videos = pendingMedia.filter((m) => m.kind === 'video').map((m) => m.file)
    if (!canSend) return
    const savedMedia = pendingMedia
    const savedTicket = ticketId
    setInput('')
    setPendingMedia([])
    setAttachMenuOpen(false)
    const ok = await sendText(text, { images, videos })
    if (ok) {
      writeDraft(savedTicket, '')
      revokeObjectUrls(savedMedia)
    } else {
      setInput(text)
      setPendingMedia(savedMedia)
    }
  }

  const onOption = async (option) => {
    if (option?.url) {
      const url = String(option.url)
      if (url.startsWith('/')) {
        navigate(url)
        if (isModal) onClose?.()
      } else if (/^https?:\/\//i.test(url)) {
        try {
          const target = new URL(url)
          if (target.origin === window.location.origin) {
            navigate(`${target.pathname}${target.search}${target.hash}`)
            if (isModal) onClose?.()
          } else {
            window.open(target.href, '_blank', 'noopener,noreferrer')
          }
        } catch {
          /* ignore bad link */
        }
      }
      return
    }
    if (option?.value === '__human__') {
      await convo.requestHuman()
      return
    }
    if (option?.value) await sendText(String(option.value))
  }

  const onRate = async (n) => {
    await convo.rate(n)
  }

  const addMediaFiles = (files) => {
    const list = Array.from(files || [])
    if (!list.length) return
    setPendingMedia((current) => {
      let imageCount = current.filter((m) => m.kind === 'image').length
      let videoCount = current.filter((m) => m.kind === 'video').length
      const next = [...current]
      let skipped = false
      for (const file of list) {
        if (!isAllowedChatMediaFile(file)) {
          skipped = true
          continue
        }
        const kind = isVideoFile(file) ? 'video' : 'image'
        if ((kind === 'image' && imageCount >= MAX_CHAT_IMAGES) || (kind === 'video' && videoCount >= MAX_CHAT_VIDEOS)) {
          skipped = true
          continue
        }
        next.push({ file, url: URL.createObjectURL(file), kind })
        if (kind === 'image') imageCount += 1
        else videoCount += 1
      }
      if (skipped) {
        setError(`Use up to ${MAX_CHAT_IMAGES} images and ${MAX_CHAT_VIDEOS} videos (JPG, PNG, GIF, WebP, MP4, WebM, MOV).`)
      }
      return next
    })
  }

  const removeMediaAt = (index) => {
    const item = pendingMedia[index]
    if (item?.url) {
      try {
        URL.revokeObjectURL(item.url)
      } catch {
        /* ignore */
      }
    }
    setPendingMedia(pendingMedia.filter((_, i) => i !== index))
  }

  const onLoadOlder = async () => {
    const el = scrollRef.current
    if (el) keepScrollRef.current = el.scrollHeight - el.scrollTop
    await convo.loadOlder()
  }

  const { loadChats } = convo
  const openPastList = useCallback(async () => {
    setView('list')
    setPastLoading(true)
    try {
      await loadChats()
    } catch (err) {
      setError(err?.message || 'Could not load your chats')
    } finally {
      setPastLoading(false)
    }
  }, [setError, loadChats])

  const startNewIssue = () => {
    setContext(null)
    convo.startNew()
    setView('chat')
  }

  const openPast = async (t) => {
    if (ticketId && String(t._id) === ticketId) {
      setView('chat')
      return
    }
    // Anything not closed can be continued.
    if (upper(t.status) !== 'CLOSED') {
      setContext(null)
      setView('chat')
      await convo.openConversation(t._id)
      return
    }
    setPastTicket(t)
    setPastMessages([])
    setView('past')
    try {
      const data = await supportTicketService.getMessages(t._id, { limit: 50 })
      setPastMessages(data?.messages || [])
    } catch (err) {
      setError(err?.message || 'Could not load that chat')
    }
  }

  if (isModal && !open) return null

  const shellClass = isModal
    ? 'fixed bottom-20 right-3 z-[60] flex h-[78vh] w-[calc(100vw-1.5rem)] max-w-md flex-col overflow-hidden rounded-t-3xl rounded-b-2xl bg-white shadow-2xl sm:bottom-24 sm:right-6 sm:h-[80vh]'
    : 'mx-auto flex min-h-[70vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-sm'

  const showLogin = authChecked && !isAuthenticated
  const headerState = showLogin ? { label: 'Help center', dot: 'bg-zinc-400' } : view === 'chat' ? state : { label: 'Your chats', dot: 'bg-zinc-400' }

  return (
    <>
      {isModal && open ? (
        <button
          type="button"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]"
          onClick={onClose}
          aria-label="Close support chat"
        />
      ) : null}
      <section className={shellClass}>
        <header className="flex shrink-0 items-center justify-between bg-black px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white ring-2 ring-white/90">
              <img src={botAvatar} alt="" className="h-9 w-9 object-contain" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold text-white">Khush Support</p>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-white/90">
                <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${headerState.dot}`} aria-hidden />
                <span className="truncate">{headerState.label}</span>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!showLogin && view === 'chat' ? (
              <button
                type="button"
                onClick={openPastList}
                className="whitespace-nowrap rounded-lg border border-white/30 px-2 py-1 text-[11px] font-medium text-white"
              >
                My chats{others.length ? ` (${others.length + (ticket && isLiveChat(ticket) ? 1 : 0)})` : ''}
                {unreadElsewhere ? <span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-rose-500" aria-label="New reply in another chat" /> : null}
              </button>
            ) : null}
            {!showLogin && view !== 'chat' ? (
              <button
                type="button"
                onClick={() => setView('chat')}
                className="rounded-lg border border-white/30 bg-white/10 px-2 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
              >
                Back to chat
              </button>
            ) : null}
            {isModal ? (
              <button
                type="button"
                onClick={onClose}
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/40 bg-white text-black"
                aria-label="Close"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14" />
                </svg>
              </button>
            ) : null}
          </div>
        </header>

        <div ref={scrollRef} className="flex-1 overflow-y-auto bg-white px-3 py-4 sm:px-4">
          {!authChecked || (enabled && loading && !ticket) ? (
            <p className="text-center text-sm text-zinc-500">Loading support…</p>
          ) : null}

          {showLogin ? (
            <div className="space-y-4 py-8 text-center">
              <p className="text-sm text-zinc-600">Sign in to chat with our support team.</p>
              <button
                type="button"
                onClick={() => openAuthModal()}
                className="rounded-xl bg-black px-5 py-2.5 text-sm font-semibold text-white"
              >
                Login / Sign up
              </button>
            </div>
          ) : null}

          {enabled && view === 'list' ? (
            <div className="space-y-3">
              {pastLoading ? <p className="text-center text-sm text-zinc-500">Loading…</p> : null}
              {!pastLoading ? (
                <button
                  type="button"
                  onClick={startNewIssue}
                  className="w-full rounded-xl bg-black px-3 py-2.5 text-sm font-semibold text-white"
                >
                  + New issue
                </button>
              ) : null}
              {!pastLoading && !chats.length ? <p className="text-center text-sm text-zinc-500">No chats yet.</p> : null}
              {sortedChats.map((t) => (
                <button
                  key={t._id}
                  type="button"
                  onClick={() => openPast(t)}
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-left transition hover:border-zinc-300"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-zinc-500">{t.orderCode || t.ticketNumber}</span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        isLiveChat(t) ? 'bg-emerald-100 text-emerald-800' : 'bg-zinc-200 text-zinc-700'
                      }`}
                    >
                      {CHAT_STATE[upper(t.status)] || 'Chat'}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-1 text-sm font-semibold text-zinc-900">
                    {t.subject}
                    {Number(t.unreadCustomerCount) > 0 && isLiveChat(t) ? (
                      <span className="ml-2 inline-block rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{t.unreadCustomerCount}</span>
                    ) : null}
                  </p>
                  {t.lastMessage ? <p className="mt-0.5 line-clamp-1 text-xs text-zinc-600">{t.lastMessage}</p> : null}
                  <p className="mt-1 text-[11px] text-zinc-500">{formatChatTime(t.updatedAt || t.createdAt)}</p>
                </button>
              ))}
            </div>
          ) : null}

          {enabled && view === 'past' && pastTicket ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3">
                <p className="font-mono text-xs text-zinc-500">{pastTicket.ticketNumber}</p>
                <p className="mt-1 text-sm font-semibold text-zinc-900">{pastTicket.subject}</p>
                <TicketMediaBlock images={pastTicket.images} videos={pastTicket.videos} />
                <p className="mt-1 text-[11px] text-zinc-500">This chat is closed. Start a new issue if you need more help.</p>
              </div>
              {pastMessages.map((m) => (
                <MessageBubble key={m._id} m={m} activeOptions={false} ticket={pastTicket} busy onOption={() => {}} onRate={() => {}} />
              ))}
            </div>
          ) : null}

          {enabled && view === 'chat' && !(loading && !ticket) ? (
            <div className="space-y-4">
              {!ticket ? (
                <div className="space-y-3">
                  <div className="flex justify-start">
                    <div className="max-w-[88%] rounded-2xl rounded-bl-md bg-zinc-100 px-4 py-2.5 text-sm leading-relaxed text-zinc-900">
                      <p>{others.length ? INTRO_NEW : INTRO}</p>
                      <OptionButtons options={STARTERS} disabled={sending} onPick={(o) => sendText(o.value)} />
                    </div>
                  </div>
                </div>
              ) : null}

              {ticket && hasOlder ? (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={onLoadOlder}
                    disabled={loadingOlder}
                    className="rounded-full border border-zinc-200 px-3 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    {loadingOlder ? 'Loading…' : 'Load earlier messages'}
                  </button>
                </div>
              ) : null}

              {messages.map((m) => (
                <MessageBubble
                  key={m._id}
                  m={m}
                  activeOptions={String(m._id) === activeOptionsId && !isClosed}
                  ticket={ticket}
                  busy={sending}
                  onOption={onOption}
                  onRate={onRate}
                />
              ))}

              {ticket && ['RESOLVED', 'CLOSED'].includes(status) && ticket.csat?.requestedAt && !ticket.csat?.rating &&
              !messages.some((m) => (m.options || []).some((o) => RATE_VALUE.test(String(o.value || '')))) ? (
                <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-center">
                  <p className="text-xs text-zinc-600">How was your support experience?</p>
                  <div className="mt-1 flex justify-center">
                    <Stars disabled={sending} onPick={onRate} />
                  </div>
                </div>
              ) : null}

              {sending ? (
                <div className="flex justify-start">
                  <div className="rounded-2xl rounded-bl-md bg-zinc-100 px-4 py-2.5 text-sm text-zinc-500">
                    {withAssistant ? 'Assistant is typing…' : 'Sending…'}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {enabled && view === 'chat' && !(loading && !ticket) ? (
          <div className="shrink-0 border-t border-zinc-200 bg-white p-3 sm:p-4">
            {context ? (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-zinc-100 px-3 py-1.5 text-[11px] text-zinc-700">
                <span className="truncate">
                  About order {context.orderCode || context.orderId}
                  {context.productName ? ` · ${context.productName}` : ''}
                </span>
                <button type="button" onClick={() => setContext(null)} className="font-bold text-zinc-500" aria-label="Remove order">
                  ×
                </button>
              </div>
            ) : null}

            {ticket && !isClosed && !['BOT', ''].includes(status) ? (
              <div className="mb-2 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-zinc-500">Need help with something else?</span>
                <button
                  type="button"
                  disabled={sending}
                  onClick={startNewIssue}
                  className="rounded-full border border-black px-2.5 py-1 font-semibold text-black disabled:opacity-50"
                >
                  + New issue
                </button>
              </div>
            ) : null}
            {status === 'RESOLVED' ? (
              <div className="mb-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => convo.closeConversation()}
                  className="text-[11px] font-semibold text-zinc-600 underline"
                >
                  End chat
                </button>
              </div>
            ) : null}

            {isClosed ? (
              <p className="text-center text-xs text-zinc-500">This chat is closed. Send a message to start a new one.</p>
            ) : null}

            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              multiple
              className="hidden"
              onChange={(e) => {
                addMediaFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <input
              ref={videoInputRef}
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              multiple
              className="hidden"
              onChange={(e) => {
                addMediaFiles(e.target.files)
                e.target.value = ''
              }}
            />
              <form onSubmit={handleSend} className="space-y-2">
                <MediaPreviewStrip items={pendingMedia} disabled={sending} onRemove={removeMediaAt} />
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => setAttachMenuOpen((v) => !v)}
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-zinc-200 text-zinc-600 hover:bg-zinc-50 disabled:opacity-50"
                      aria-label="Attach photo or video"
                      aria-expanded={attachMenuOpen}
                    >
                      <AttachIcon />
                    </button>
                    {attachMenuOpen ? (
                      <div className="absolute bottom-full left-0 z-10 mb-2 min-w-[9rem] overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-lg">
                        <button
                          type="button"
                          onClick={() => {
                            imageInputRef.current?.click()
                            setAttachMenuOpen(false)
                          }}
                          className="block w-full px-4 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-50"
                        >
                          Photo
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            videoInputRef.current?.click()
                            setAttachMenuOpen(false)
                          }}
                          className="block w-full px-4 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-50"
                        >
                          Video
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => onInput(e.target.value)}
                    placeholder={status === 'OPEN' && withAssistant ? 'Ask me anything while you wait…' : withAssistant ? 'Ask the assistant…' : 'Type a message…'}
                    className="min-h-[48px] flex-1 rounded-full border border-zinc-200 px-5 py-3 text-sm outline-none focus:border-zinc-400"
                  />
                  <button
                    type="submit"
                    disabled={!canSend}
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white ${
                      canSend ? 'bg-black hover:bg-zinc-800' : 'cursor-not-allowed bg-zinc-300'
                    }`}
                    aria-label="Send"
                  >
                    <SendIcon />
                  </button>
                </div>
              </form>
            {error ? <p className="mt-2 text-center text-[11px] text-rose-600">{error}</p> : null}
          </div>
        ) : error && enabled ? (
          <p className="shrink-0 border-t border-zinc-200 px-4 py-2 text-center text-[11px] text-rose-600">{error}</p>
        ) : null}
      </section>
    </>
  )
}
