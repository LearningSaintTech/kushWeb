import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../app/context/AuthContext'
import { authService } from '../../services/auth.service.js'
import { validatePincode } from '../../services/pincode.service.js'
import { trackEvent } from '../../analytics'
import { ROUTES } from '../../utils/constants'
import PageTitle from '../../shared/ui/PageTitle'
import { PAGE_CONTAINER, PAGE_SHELL } from '../../shared/ui/pageLayout'

const LETTERS_ONLY = /^[A-Za-z\s]+$/
const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/
const EMAIL_INPUT = /[^A-Za-z0-9@._%+-]/g

function validateProfileForm(form) {
  const name = (form.name || '').trim()
  const email = (form.email || '').trim()
  const city = (form.city || '').trim()
  const pin = (form.pinCode || '').trim()

  if (!name) return 'Name is required'
  if (!LETTERS_ONLY.test(name)) return 'Name should contain letters only'
  if (email && !EMAIL_PATTERN.test(email)) return 'Please enter a valid email address'
  if (city && !LETTERS_ONLY.test(city)) return 'City should contain letters only'
  if (pin && !/^\d{6}$/.test(pin)) return 'Pin code must be exactly 6 digits'

  return null
}

/** Stored DOB (ISO date-time, saved at UTC midnight) → "YYYY-MM-DD" for a date input. */
function toDobInput(value) {
  if (!value) return ''
  const s = String(value)
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''
}

/** Today as YYYY-MM-DD in the shopper's time zone (max for the date picker). */
function todayLocalIso() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function ProfileUpdatePage() {
  const navigate = useNavigate()
  const { user, isAuthenticated, authChecked, refreshUser, openAuthModal } = useAuth()

  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(false)
  const [form, setForm] = useState({
    name: '',
    email: '',
    address: '',
    city: '',
    pinCode: '',
    dob: '',
  })
  /** DOB as loaded from the server; only sent on save when the shopper changed it. */
  const [loadedDob, setLoadedDob] = useState('')
  const [profileImageFile, setProfileImageFile] = useState(null)
  const [profileImagePreview, setProfileImagePreview] = useState(null)

  // Redirect if not authenticated
  useEffect(() => {
    if (!authChecked) return
    if (!isAuthenticated) {
      openAuthModal(ROUTES.PROFILE_UPDATE)
      navigate(`${ROUTES.AUTH}?redirect=${encodeURIComponent(ROUTES.PROFILE_UPDATE)}`)
      return
    }
  }, [authChecked, isAuthenticated, navigate, openAuthModal])

  // Load profile into form
  useEffect(() => {
    if (!isAuthenticated) return
    let cancelled = false
    setLoading(true)
    setError(null)

    const applyProfile = (data) => {
      if (cancelled || !data) return
      setForm({
        name: data.name ?? '',
        email: data.email ?? '',
        address: data.address ?? '',
        city: data.city ?? '',
        pinCode: data.pinCode ? String(data.pinCode) : '',
        dob: toDobInput(data.dob),
      })
      setLoadedDob(toDobInput(data.dob))
      if (data.profileImage) setProfileImagePreview(data.profileImage)
    }

    if (user?.name || user?.email) {
      applyProfile(user)
    }

    authService
      .getProfile()
      .then((res) => {
        const data = res?.data?.data ?? res?.data
        applyProfile(data)
      })
      .catch(async (err) => {
        const refreshed = await refreshUser()
        if (refreshed) {
          applyProfile(refreshed)
          return
        }
        if (!cancelled && user?.name) {
          applyProfile(user)
          return
        }
        if (!cancelled) {
          setError(err?.response?.data?.message ?? 'Failed to load profile')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [isAuthenticated, refreshUser, user])

  const handleChange = (e) => {
    const { name, value } = e.target
    let nextValue = value

    if (name === 'name' || name === 'city') {
      nextValue = value.replace(/[^A-Za-z\s]/g, '')
    } else if (name === 'pinCode') {
      nextValue = value.replace(/\D/g, '').slice(0, 6)
    } else if (name === 'email') {
      nextValue = value.replace(EMAIL_INPUT, '')
    }

    setForm((prev) => ({ ...prev, [name]: nextValue }))
    setError(null)
  }

  const handleImageChange = (e) => {
    const file = e.target.files?.[0]
    if (file) {
      setProfileImageFile(file)
      const url = URL.createObjectURL(file)
      setProfileImagePreview(url)
      return () => URL.revokeObjectURL(url)
    } else {
      setProfileImageFile(null)
      setProfileImagePreview(user?.profileImage ?? null)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError(null)
    setSuccess(false)

    const validationError = validateProfileForm(form)
    if (validationError) {
      setError(validationError)
      return
    }

    const pin = (form.pinCode || '').trim()
    if (pin) {
      const pinCheck = await validatePincode(pin)
      if (!pinCheck.valid) {
        const msg = 'Please enter a valid pincode'
        setError(msg)
        window.alert(msg)
        return
      }
    }

    setSubmitting(true)
    try {
      const formData = new FormData()
      formData.append('name', (form.name || '').trim())
      formData.append('email', (form.email || '').trim())
      formData.append('address', (form.address || '').trim())
      formData.append('city', (form.city || '').trim())
      if (pin) formData.append('pinCode', pin)
      // Empty string clears it on the server, so send only when it was changed here.
      if ((form.dob || '') !== loadedDob) formData.append('dob', form.dob || '')
      if (profileImageFile) formData.append('profileImage', profileImageFile)

      const res = await authService.updateProfile(formData)
      const updated = res?.data?.data ?? res?.data
      trackEvent({ eventType: 'profile_updated' })
      if (refreshUser) await refreshUser()
      setSuccess(true)
      setLoadedDob(form.dob || '')
      setProfileImageFile(null)
      if (updated?.profileImage) setProfileImagePreview(updated.profileImage)
    } catch (err) {
      setError(err?.response?.data?.message ?? 'Failed to update profile')
    } finally {
      setSubmitting(false)
    }
  }

  if (!authChecked || (!isAuthenticated && authChecked)) {
    return (
      <div className="min-h-screen bg-white pt-24 pb-16 flex items-center justify-center">
        <p className="font-inter text-gray-500">Redirecting…</p>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-white pt-24 pb-16 flex items-center justify-center">
        <p className="font-inter text-gray-500">Loading profile…</p>
      </div>
    )
  }

  return (
    <div className={PAGE_SHELL}>
      <div className={PAGE_CONTAINER}>
        <div className="max-w-xl">
        <Link
          to={ROUTES.HOME}
          className="font-inter text-sm text-gray-500 hover:text-black uppercase tracking-wider mb-6 inline-block"
        >
          ← Back
        </Link>
        <PageTitle className="mb-2">Update Profile</PageTitle>
        <p className="font-inter text-gray-600 text-sm mb-8">
          Edit your name, email, date of birth, address and profile photo.
        </p>

        <form onSubmit={handleSubmit} className="space-y-6">
          {error && (
            <div className="flex items-center gap-2.5 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-red-700 shadow-sm">
              <svg className="h-4 w-4 shrink-0 text-red-600" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
              <span>{error}</span>
            </div>
          )}
          {success && (
            <div className="font-inter p-3 rounded-lg bg-green-50 text-green-800 text-sm">
              Profile updated successfully.
            </div>
          )}

          {/* Profile image */}
          <div className="flex flex-col items-start gap-3">
            <label className="font-inter text-sm font-medium text-black uppercase tracking-wider">
              Profile Photo
            </label>
            <div className="flex items-center gap-4">
              <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-gray-200 bg-gray-100 shrink-0">
                {profileImagePreview ? (
                  <img
                    src={profileImagePreview}
                    alt="Profile"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-gray-400 text-2xl font-semibold">
                    {form.name ? form.name.charAt(0).toUpperCase() : '?'}
                  </div>
                )}
              </div>
              <label className="font-inter text-sm cursor-pointer px-4 py-2 border border-black text-black hover:bg-gray-50 transition-colors">
                Choose file
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleImageChange}
                />
              </label>
            </div>
          </div>

          <div>
            <label htmlFor="name" className="font-inter block text-sm font-medium text-black uppercase tracking-wider mb-1">
              Name <span className="text-red-500">*</span>
            </label>
            <input
              id="name"
              name="name"
              type="text"
              value={form.name}
              onChange={handleChange}
              pattern="[A-Za-z\s]+"
              title="Letters only"
              className="font-inter w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent"
              placeholder="Your name"
            />
          </div>

          <div>
            <label htmlFor="email" className="font-inter block text-sm font-medium text-black uppercase tracking-wider mb-1">
              Email <span className="normal-case font-normal text-gray-500"></span>
            </label>
            <input
              id="email"
              name="email"
              type="text"
              inputMode="email"
              autoComplete="email"
              value={form.email}
              onChange={handleChange}
              pattern="[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"
              title="Enter a valid email address"
              className="font-inter w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent"
              placeholder="your@email.com"
            />
          </div>

          <div>
            <label htmlFor="dob" className="font-inter block text-sm font-medium text-black uppercase tracking-wider mb-1">
              Date of birth <span className="normal-case font-normal text-gray-500">(optional)</span>
            </label>
            <input
              id="dob"
              name="dob"
              type="date"
              value={form.dob}
              onChange={handleChange}
              min="1900-01-01"
              max={todayLocalIso()}
              className="font-inter w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent"
            />
          </div>

          {/* <div>
            <label htmlFor="address" className="font-inter block text-sm font-medium text-black uppercase tracking-wider mb-1">
              Address
            </label>
            <textarea
              id="address"
              name="address"
              rows={3}
              value={form.address}
              onChange={handleChange}
              className="font-inter w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent resize-none"
              placeholder="Street, area"
            />
          </div> */}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="city" className="font-inter block text-sm font-medium text-black uppercase tracking-wider mb-1">
                City
              </label>
              <input
                id="city"
                name="city"
                type="text"
                value={form.city}
                onChange={handleChange}
                pattern="[A-Za-z\s]+"
                title="Letters only"
                className="font-inter w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent"
                placeholder="City"
              />
            </div>
            <div>
              <label htmlFor="pinCode" className="font-inter block text-sm font-medium text-black uppercase tracking-wider mb-1">
                Pin Code
              </label>
              <input
                id="pinCode"
                name="pinCode"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={form.pinCode}
                onChange={handleChange}
                onBlur={async () => {
                  const pin = (form.pinCode || '').trim()
                  if (pin.length === 6) {
                    const check = await validatePincode(pin)
                    if (!check.valid) {
                      const msg = 'Please enter a valid pincode'
                      setError(msg)
                      window.alert(msg)
                    }
                  } else if (pin.length > 0 && pin.length < 6) {
                    setError('Please enter a valid pincode')
                  }
                }}
                pattern="\d{6}"
                title="Enter a 6-digit pin code"
                className="font-inter w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent"
                placeholder="6-digit pin code"
              />
            </div>
          </div>

          <div className="pt-2 flex flex-col sm:flex-row gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="font-inter cursor-pointer px-6 py-3 bg-black text-white text-sm font-semibold uppercase tracking-wide hover:bg-gray-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
            >
              {submitting ? 'Saving…' : 'Save changes'}
            </button>
            <Link
              to={ROUTES.HOME}
              className="font-inter px-6 py-3 border border-black text-black text-sm font-semibold uppercase tracking-wide hover:bg-gray-50 text-center transition-colors"
            >
              Cancel
            </Link>
          </div>
        </form>
        </div>
      </div>
    </div>
  )
}
