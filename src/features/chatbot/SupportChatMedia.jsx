/** Media + icon pieces shared by the support chat views. */
import SafeExternalLink from '../../shared/components/SafeExternalLink.jsx'
import { getSafeHttpHref } from '../../utils/safeUrl.util.js'

export function SendIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
    </svg>
  )
}

export function AttachIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
      />
    </svg>
  )
}

export function collectMessageMedia(message) {
  const images = [...(message?.images || [])]
  const videos = [...(message?.videos || [])]
  for (const row of message?.attachments || []) {
    if (!row?.url) continue
    const type = String(row.type || '').toLowerCase()
    if (type.startsWith('video/')) videos.push(row)
    else images.push(row)
  }
  return { images, videos }
}

export function MessageMedia({ message }) {
  const { images, videos } = collectMessageMedia(message)
  if (!images.length && !videos.length) return null

  return (
    <div className="mt-2 space-y-2">
      {images.map((item, index) => {
        const safeSrc = getSafeHttpHref(item?.url)
        if (!safeSrc) return null
        return (
          <SafeExternalLink key={`img-${index}`} href={safeSrc}>
            <img
              src={safeSrc}
              alt=""
              className="max-h-48 w-full rounded-lg object-cover"
              loading="lazy"
            />
          </SafeExternalLink>
        )
      })}
      {videos.map((item, index) => {
        const safeSrc = getSafeHttpHref(item?.url)
        if (!safeSrc) return null
        return (
          <video
            key={`vid-${index}`}
            src={safeSrc}
            controls
            playsInline
            preload="metadata"
            className="max-h-48 w-full rounded-lg bg-black/10"
          />
        )
      })}
    </div>
  )
}

export function MediaPreviewStrip({ items, onRemove, disabled }) {
  if (!items.length) return null

  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {items.map((item, index) => (
        <div key={`${item.file.name}-${index}`} className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50">
          {item.kind === 'video' ? (
            <video src={item.url} className="h-full w-full object-cover" muted playsInline />
          ) : (
            <img src={item.url} alt="" className="h-full w-full object-cover" />
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRemove(index)}
            className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-[10px] font-bold text-white disabled:opacity-50"
            aria-label="Remove attachment"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

export function TicketMediaBlock({ images = [], videos = [] }) {
  if (!images.length && !videos.length) return null

  return (
    <div className="mt-2 space-y-2">
      <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">Attached proof</p>
      <div className="flex flex-wrap gap-2">
        {images.map((item, index) => {
          const safeSrc = getSafeHttpHref(item?.url)
          if (!safeSrc) return null
          return (
            <SafeExternalLink
              key={`ticket-img-${index}`}
              href={safeSrc}
              className="block h-20 w-20 overflow-hidden rounded-lg border border-zinc-200"
            >
              <img src={safeSrc} alt="" className="h-full w-full object-cover" loading="lazy" />
            </SafeExternalLink>
          )
        })}
        {videos.map((item, index) => {
          const safeSrc = getSafeHttpHref(item?.url)
          if (!safeSrc) return null
          return (
            <video
              key={`ticket-vid-${index}`}
              src={safeSrc}
              controls
              playsInline
              preload="metadata"
              className="h-20 w-32 rounded-lg border border-zinc-200 bg-black/5 object-cover"
            />
          )
        })}
      </div>
    </div>
  )
}

