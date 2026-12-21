import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNotification } from '../../app/context/NotificationContext'
import { supportTicketService } from '../../services/supportTicket.service.js'
import { agentNameFromMessages, isLiveChat, mergeMessages } from './supportShared'

const PAGE = 30
const POLL_MS = 8000

/**
 * The customer's support conversations, one per issue: AI first, then a person.
 * One is on screen at a time; `chats` lists them all, with unread counts.
 * Live updates come over the shared notification socket (ticket room + user room);
 * polling runs only while that socket is down.
 */
export function useSupportConversation({ enabled }) {
  const { socketRef } = useNotification()
  const [ticket, setTicket] = useState(null)
  const [messages, setMessages] = useState([])
  const [hasOlder, setHasOlder] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const [liveAgentName, setLiveAgentName] = useState(null)

  const [chats, setChats] = useState([])

  const newIssueRef = useRef(false)
  const chatsTimerRef = useRef(null)
  /** The chat on screen. Set by hand wherever the chat changes, so it is right while one is loading. */
  const ticketIdRef = useRef(null)
  const socketBoundRef = useRef(null)
  const joinedRef = useRef(null)

  const refreshTicket = useCallback(async (id = ticketIdRef.current) => {
    if (!id) return null
    const fresh = await supportTicketService.getTicket(id)
    if (fresh && String(fresh._id) === ticketIdRef.current) setTicket(fresh)
    return fresh
  }, [])

  const loadLatest = useCallback(async (id = ticketIdRef.current, { replace = false } = {}) => {
    if (!id) return
    const data = await supportTicketService.getMessages(id, { limit: PAGE })
    if (String(id) !== ticketIdRef.current) return
    setMessages((cur) => (replace ? mergeMessages([], data?.messages || []) : mergeMessages(cur, data?.messages || [])))
    if (replace) setHasOlder(Boolean(data?.hasOlder))
  }, [])

  const loadChats = useCallback(async () => {
    const data = await supportTicketService.listTickets({ limit: 30 })
    const rows = (data?.tickets || []).map((t) =>
      // What is on screen has been read.
      String(t._id) === ticketIdRef.current ? { ...t, unreadCustomerCount: 0 } : t,
    )
    setChats(rows)
    return rows
  }, [])
  // Several events can arrive together: refresh the list once.
  const refreshChatsSoon = useCallback(() => {
    clearTimeout(chatsTimerRef.current)
    chatsTimerRef.current = setTimeout(() => loadChats().catch(() => {}), 400)
  }, [loadChats])
  useEffect(() => () => clearTimeout(chatsTimerRef.current), [])

  /** Show one of the customer's chats. */
  const openConversation = useCallback(
    async (id) => {
      const next = String(id)
      newIssueRef.current = false
      ticketIdRef.current = next
      setError('')
      setTicket(null)
      setMessages([])
      setHasOlder(false)
      setLoading(true)
      try {
        const fresh = await supportTicketService.getTicket(next)
        if (ticketIdRef.current !== next) return
        setTicket(fresh)
        await loadLatest(next, { replace: true })
        refreshChatsSoon()
      } catch (err) {
        setError(err?.message || 'Could not load that chat')
      } finally {
        setLoading(false)
      }
    },
    [loadLatest, refreshChatsSoon],
  )

  /** Blank chat for a separate issue; it is created with the first message. */
  const startNew = useCallback(() => {
    newIssueRef.current = true
    ticketIdRef.current = null
    setError('')
    setTicket(null)
    setMessages([])
    setHasOlder(false)
    refreshChatsSoon()
  }, [refreshChatsSoon])

  // First load: the latest open conversation, if any.
  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    newIssueRef.current = false
    refreshChatsSoon()
    try {
      const current = await supportTicketService.getCurrentConversation()
      ticketIdRef.current = current?._id ? String(current._id) : null
      setTicket(current)
      setMessages([])
      setHasOlder(false)
      if (current?._id) await loadLatest(current._id, { replace: true })
    } catch (err) {
      setError(err?.message || 'Could not load your chat')
    } finally {
      setLoading(false)
    }
  }, [loadLatest, refreshChatsSoon])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])

  const loadOlder = useCallback(async () => {
    const id = ticketIdRef.current
    const oldest = messages[0]?._id
    if (!id || !oldest || loadingOlder) return
    setLoadingOlder(true)
    try {
      const data = await supportTicketService.getMessages(id, { limit: PAGE, before: oldest })
      setMessages((cur) => mergeMessages(data?.messages || [], cur))
      setHasOlder(Boolean(data?.hasOlder))
    } catch (err) {
      setError(err?.message || 'Could not load older messages')
    } finally {
      setLoadingOlder(false)
    }
  }, [messages, loadingOlder])

  // Agent name from a status event belongs to that conversation only.
  useEffect(() => {
    setLiveAgentName(null)
  }, [ticket?._id])

  // ---------------------------------------------------------------- socket
  useEffect(() => {
    if (!enabled) return undefined

    const onMessage = (payload) => {
      const id = String(payload?.ticketId || '')
      if (!id || !payload?.message || payload.message.internal) return
      if (id !== ticketIdRef.current) {
        refreshChatsSoon()
        return
      }
      setMessages((cur) => mergeMessages(cur, [payload.message]))
    }
    const onStatus = (payload) => {
      const id = String(payload?.ticketId || '')
      if (!id) return
      refreshChatsSoon()
      if (id !== ticketIdRef.current) return
      if (payload.agentName) setLiveAgentName(payload.agentName)
      if (payload.status) setTicket((t) => (t ? { ...t, status: payload.status } : t))
      refreshTicket(id).catch(() => {})
    }
    const join = (s) => {
      const id = ticketIdRef.current
      if (!s?.connected || !id) return
      s.emit('ticket:join', { ticketId: id })
      joinedRef.current = id
    }
    const onConnect = () => {
      setConnected(true)
      join(socketBoundRef.current)
      // Catch up on anything missed while offline.
      loadLatest().catch(() => {})
      refreshTicket().catch(() => {})
    }
    const onDisconnect = () => setConnected(false)

    const unbind = (s) => {
      if (!s) return
      s.off('ticket:message', onMessage)
      s.off('ticket:status', onStatus)
      s.off('connect', onConnect)
      s.off('disconnect', onDisconnect)
    }

    // The notification socket is created/replaced elsewhere (on login); keep following it.
    const bind = () => {
      const s = socketRef?.current || null
      if (s !== socketBoundRef.current) {
        unbind(socketBoundRef.current)
        socketBoundRef.current = s
        joinedRef.current = null
        if (s) {
          s.on('ticket:message', onMessage)
          s.on('ticket:status', onStatus)
          s.on('connect', onConnect)
          s.on('disconnect', onDisconnect)
        }
      }
      setConnected(Boolean(s?.connected))
      if (s?.connected && ticketIdRef.current && joinedRef.current !== ticketIdRef.current) join(s)
    }
    bind()
    const timer = setInterval(bind, 1500)
    return () => {
      clearInterval(timer)
      const s = socketBoundRef.current
      if (s && joinedRef.current) s.emit('ticket:leave', { ticketId: joinedRef.current })
      unbind(s)
      socketBoundRef.current = null
      joinedRef.current = null
    }
  }, [enabled, socketRef, loadLatest, refreshTicket, refreshChatsSoon])

  // Join the room as soon as a (new) conversation exists.
  useEffect(() => {
    const s = socketBoundRef.current
    const id = ticket?._id ? String(ticket._id) : null
    if (!s?.connected || !id || joinedRef.current === id) return
    if (joinedRef.current) s.emit('ticket:leave', { ticketId: joinedRef.current })
    s.emit('ticket:join', { ticketId: id })
    joinedRef.current = id
  }, [ticket?._id])

  // Polling fallback — only while the socket is down.
  useEffect(() => {
    if (!enabled || connected || !ticket?._id) return undefined
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      loadLatest().catch(() => {})
      refreshTicket().catch(() => {})
      loadChats().catch(() => {})
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [enabled, connected, ticket?._id, loadLatest, refreshTicket, loadChats])

  // ---------------------------------------------------------------- actions
  const send = useCallback(
    async ({ text = '', images = [], videos = [], context = null } = {}) => {
      const sentFrom = ticketIdRef.current
      setSending(true)
      setError('')
      try {
        const data = await supportTicketService.sendConversationMessage({
          message: text,
          images,
          videos,
          context,
          ticketId: sentFrom,
          newIssue: newIssueRef.current,
        })
        refreshChatsSoon()
        // They opened another chat while this was sending: leave that one on screen.
        if (ticketIdRef.current !== sentFrom) return true
        newIssueRef.current = false
        const next = data?.ticket || null
        const nextId = next?._id ? String(next._id) : null
        const switched = nextId && nextId !== ticketIdRef.current
        ticketIdRef.current = nextId
        setTicket(next)
        const fresh = [data?.message, data?.botMessage].filter(Boolean)
        if (switched) {
          setMessages(mergeMessages([], fresh))
          // A new chat may already hold a greeting / system line.
          await loadLatest(nextId, { replace: true })
        } else {
          setMessages((cur) => mergeMessages(cur, fresh))
        }
        return true
      } catch (err) {
        setError(err?.message || 'Send failed')
        return false
      } finally {
        setSending(false)
      }
    },
    [loadLatest, refreshChatsSoon],
  )

  const requestHuman = useCallback(async () => {
    const id = ticketIdRef.current
    if (!id) return send({ text: '__human__' })
    setSending(true)
    setError('')
    try {
      const t = await supportTicketService.requestHuman(id)
      if (t) setTicket((cur) => ({ ...(cur || {}), ...t }))
      await loadLatest(id)
      await refreshTicket(id)
      return true
    } catch (err) {
      setError(err?.message || 'Could not connect you to our team')
      return false
    } finally {
      setSending(false)
    }
  }, [loadLatest, refreshTicket, send])

  const rate = useCallback(async (rating) => {
    const id = ticketIdRef.current
    if (!id) return false
    setError('')
    try {
      await supportTicketService.rateConversation(id, { rating })
      setTicket((t) => (t ? { ...t, csat: { ...(t.csat || {}), rating, at: new Date().toISOString() } } : t))
      return true
    } catch (err) {
      setError(err?.message || 'Could not save your rating')
      return false
    }
  }, [])

  const closeConversation = useCallback(async () => {
    const id = ticketIdRef.current
    if (!id) return
    try {
      await supportTicketService.closeTicket(id)
      ticketIdRef.current = null
      setTicket(null)
      setMessages([])
      setHasOlder(false)
      refreshChatsSoon()
    } catch (err) {
      setError(err?.message || 'Could not close the chat')
    }
  }, [refreshChatsSoon])

  const agentName = useMemo(() => liveAgentName || agentNameFromMessages(messages), [liveAgentName, messages])

  /** Other chats still open, and unread replies in them. */
  const others = chats.filter((c) => isLiveChat(c) && String(c._id) !== String(ticket?._id || ''))
  const unreadElsewhere = others.filter((c) => Number(c.unreadCustomerCount) > 0).length

  return {
    chats,
    others,
    unreadElsewhere,
    loadChats,
    openConversation,
    startNew,
    ticket,
    messages,
    hasOlder,
    loading,
    loadingOlder,
    sending,
    error,
    setError,
    connected,
    agentName,
    reload: load,
    loadOlder,
    send,
    requestHuman,
    rate,
    closeConversation,
  }
}
