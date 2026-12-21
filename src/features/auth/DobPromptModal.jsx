import { useState } from 'react'
import { useAuth } from '../../app/context/AuthContext'
import { authService } from '../../services/auth.service.js'
import { trackEvent } from '../../analytics'
import { getApiErrorMessage } from '../../utils/apiErrors.js'

/** "Later" hides the prompt until the shopper opens the site again (new tab / browser session). */
const DISMISS_KEY_PREFIX = 'khush:dobPromptDismissed:'

function todayLocalIso() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function userIdOf(user) {
  return String(user?._id ?? user?.id ?? user?.userId ?? '')
}

function wasDismissed(userId) {
  try {
    return sessionStorage.getItem(DISMISS_KEY_PREFIX + userId) === '1'
  } catch {
    return false
  }
}

function rememberDismissed(userId) {
  try {
    sessionStorage.setItem(DISMISS_KEY_PREFIX + userId, '1')
  } catch {
    /* storage blocked: the prompt just comes back on the next page load */
  }
}

/**
 * Asks a signed-in shopper for their date of birth when their profile has none.
 * Shown after sign-in / sign-up and when the site opens with a saved session.
 * Only a full profile from getProfile counts (it always has phoneNumber); the minimal
 * user built from the token has no profile fields, so it never triggers the prompt.
 */
export default function DobPromptModal() {
  const { user, isAuthenticated, authChecked, authModalOpen, refreshUser } = useAuth()
  const [dob, setDob] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [dismissedFor, setDismissedFor] = useState('')

  const userId = userIdOf(user)
  const needsDob =
    authChecked &&
    isAuthenticated &&
    Boolean(userId) &&
    Boolean(user?.phoneNumber) &&
    !user?.dob &&
    dismissedFor !== userId &&
    !wasDismissed(userId)
  const open = needsDob && !authModalOpen

  if (!open) return null

  const handleLater = () => {
    rememberDismissed(userId)
    setDismissedFor(userId)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!dob) {
      setError('Please choose your date of birth')
      return
    }
    setSaving(true)
    setError('')
    try {
      const formData = new FormData()
      formData.append('dob', dob)
      await authService.updateProfile(formData)
      // Analytics only accepts known event types; a DOB save is a profile update.
      trackEvent({ eventType: 'profile_updated' })
      await refreshUser?.()
      // If the refresh failed, still close: the date is saved and the next load will have it.
      setDismissedFor(userId)
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not save your date of birth. Please try again.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-100 flex items-center justify-center p-4 bg-gray-900/80 font-inter"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dob-prompt-title"
    >
      <div className="relative w-full max-w-md bg-white rounded-lg shadow-2xl border border-gray-200 overflow-hidden">
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <h1 id="dob-prompt-title" className="text-2xl font-bold text-black uppercase tracking-wide">
            Your birthday
          </h1>
          <p className="text-sm text-gray-600">
            Add your date of birth so we can send you a birthday surprise.
          </p>
          {error && (
            <div className="p-3 rounded border border-red-200 bg-red-50 text-red-700 text-sm">{error}</div>
          )}
          <div>
            <label htmlFor="dob-prompt-input" className="block text-gray-500 text-xs mb-1 uppercase tracking-wide">
              Date of birth
            </label>
            <input
              id="dob-prompt-input"
              type="date"
              value={dob}
              onChange={(e) => {
                setDob(e.target.value)
                setError('')
              }}
              min="1900-01-01"
              max={todayLocalIso()}
              required
              autoFocus
              className="w-full border border-black bg-white px-3 py-3 text-gray-900 focus:outline-none focus:ring-1 focus:ring-black font-inter text-sm uppercase"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full bg-black py-3 text-white font-semibold uppercase text-sm hover:bg-gray-800 transition-colors disabled:opacity-50 font-inter"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            onClick={handleLater}
            disabled={saving}
            className="w-full border border-black bg-white py-3 text-black font-semibold uppercase text-sm hover:bg-gray-50 transition-colors disabled:opacity-50 font-inter"
          >
            Later
          </button>
        </form>
      </div>
    </div>
  )
}
