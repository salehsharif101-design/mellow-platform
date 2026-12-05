import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { useHideChrome } from '../../components/Layout.jsx'
import { useDraftAutosave } from '../../lib/useDraftAutosave.js'
import { resolveEmployerId } from '../../lib/employerAccess.js'
import { supabase } from '../../lib/supabase.js'
import { notify } from '../../lib/notify.js'
import ConfirmModal from '../../components/ConfirmModal.jsx'
import { deleteAccount } from '../../lib/deleteAccount.js'
import { usePersistedState } from '../../lib/usePersistedState.js'
import { parseYearEstablished } from '../../lib/yearEstablished.js'
import OnboardingWelcome from './OnboardingWelcome.jsx'
import OnboardingCelebration from './OnboardingCelebration.jsx'
import PageLoading from '../../components/PageLoading.jsx'
import { discardCachedPages } from '../../lib/dashboardCache.js'

const COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-500', '500+']
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']
const MAX_LOGO_BYTES = 5 * 1024 * 1024
const MAX_HIGHLIGHT_LENGTH = 150
const MAX_ABOUT_LENGTH = 300

export default function EmployerOnboarding() {
  const { user } = useAuth()
  const navigate = useNavigate()

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Defaults to true (assume mid-onboarding) so chrome stays hidden by
  // default until loadProfile() confirms the real value — avoids a flash
  // of the nav bar while the profile is still loading.
  const [wasIncomplete, setWasIncomplete] = useState(true)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [showWelcome, setShowWelcome] = useState(false)
  // Persisted (not plain useState) so a same-tab reload right after
  // finishing — the browser discarding this tab under the memory pressure
  // of a link just opened in a new one is the common real-world trigger —
  // resumes the celebration/work-library-tip flow instead of losing its
  // place and falling back to the plain onboarding form.
  const [justCompleted, setJustCompleted] = usePersistedState('mellow_onboarding_employer_just_completed', false)
  // Captured only from the very first render — the one and only way
  // justCompleted can already be true before this component has done
  // anything itself this mount is a stale sessionStorage value left over
  // from an earlier completion the employer never formally exited (e.g.
  // they navigated elsewhere instead of clicking through the celebration/
  // work-library-tip screens, then came back to /employer/onboarding
  // later in the same tab session). A genuine, brand new completion
  // happening during THIS mount instead has justCompleted start false and
  // only flip to true as a direct result of the save handler below — see
  // the effect after loadProfile, which redirects away for the stale case.
  const justCompletedOnMountRef = useRef(justCompleted)

  const [companyName, setCompanyName] = useState('')
  const [industry, setIndustry] = useState('')
  const [companySize, setCompanySize] = useState(COMPANY_SIZES[0])
  const [country, setCountry] = useState('')
  const [headline, setHeadline] = useState('')
  const [yearEstablished, setYearEstablished] = useState('')
  const [websiteUrl, setWebsiteUrl] = useState('')
  const [linkedinUrl, setLinkedinUrl] = useState('')
  const [about, setAbout] = useState('')
  const [cultureDescription, setCultureDescription] = useState('')
  const [typicalRoles, setTypicalRoles] = useState('')
  const [companyHighlight, setCompanyHighlight] = useState('')
  const [logoFile, setLogoFile] = useState(null)
  const [logoPreviewUrl, setLogoPreviewUrl] = useState(null)
  const [logoError, setLogoError] = useState('')

  const draftLoadedRef = useRef(false)
  const yearInputRef = useRef(null)
  const linkedinInputRef = useRef(null)

  useEffect(() => {
    if (!user) return

    async function loadProfile() {
      // Use a freshly-verified user id (not the possibly-stale one from
      // AuthContext's cached session) so the upsert's user_id always matches
      // what auth.uid() will resolve to server-side for this exact request.
      const { data: { user: freshUser }, error: userError } = await supabase.auth.getUser()
      if (userError || !freshUser) {
        setError(userError?.message || 'Your session has expired — please log in again.')
        setLoading(false)
        return
      }

      // A team member already belongs to a company — send them straight to
      // its dashboard instead of the upsert below creating a second, blank
      // employer_profiles row under their own user_id.
      const { employerId, isOwner } = await resolveEmployerId(freshUser.id)
      if (employerId && !isOwner) {
        navigate('/employer/dashboard')
        return
      }

      const upsertPayload = { user_id: freshUser.id }

      const { data, error: fetchError } = await supabase
        .from('employer_profiles')
        .upsert(upsertPayload, { onConflict: 'user_id', ignoreDuplicates: true })
        .select()
        .maybeSingle()

      if (fetchError) {
        setError(fetchError.message)
        setLoading(false)
        return
      }

      const profile =
        data ??
        (
          await supabase.from('employer_profiles').select('*').eq('user_id', freshUser.id).single()
        ).data

      if (profile) {
        setCompanyName(profile.company_name || '')
        setIndustry(profile.industry || '')
        setCompanySize(profile.company_size || COMPANY_SIZES[0])
        setCountry(profile.country || '')
        setHeadline(profile.headline || '')
        setYearEstablished(profile.year_established ? String(profile.year_established) : '')
        setWebsiteUrl(profile.website_url || '')
        setLinkedinUrl(profile.linkedin_url || '')
        setAbout(profile.about || '')
        setCultureDescription(profile.culture_description || '')
        setTypicalRoles(profile.typical_roles || '')
        setCompanyHighlight(profile.company_highlight || '')
        setLogoPreviewUrl(profile.logo_url || null)
        // onboarding_step, not company_name — company_name may already be
        // set from an autosaved draft even though the rest of the form
        // (and thus onboarding itself) is still incomplete.
        setWasIncomplete((profile.onboarding_step || 1) < 2)
        setShowWelcome(!profile.company_name)
      }
      setLoading(false)
      draftLoadedRef.current = true
    }

    loadProfile()
  }, [user])

  // Sends an already-onboarded employer straight to their dashboard instead
  // of re-showing the celebration screen when justCompleted is stale (see
  // justCompletedOnMountRef above) — only once loadProfile has actually
  // confirmed completion (wasIncomplete false), so this can't fire against
  // the default-true placeholder while that load is still in flight.
  useEffect(() => {
    if (loading) return
    if (justCompleted && justCompletedOnMountRef.current && !wasIncomplete) {
      navigate('/employer/dashboard', { replace: true })
    }
  }, [loading, justCompleted, wasIncomplete, navigate])

  useHideChrome(wasIncomplete)

  // Autosaves the in-progress form as a draft (without marking onboarding
  // complete) so it survives a refresh, a tab switch, or the browser being
  // closed before the employer clicks "Continue". Skipped once onboarding is
  // actually done, on the welcome screen, or before the initial load — so it
  // never overwrites a saved profile with blank initial state.
  useDraftAutosave(
    async () => {
      const { data: { user: freshUser } } = await supabase.auth.getUser()
      if (!freshUser) return
      await supabase
        .from('employer_profiles')
        .upsert(
          {
            user_id: freshUser.id,
            company_name: companyName.trim(),
            industry: industry.trim(),
            company_size: companySize,
            country: country || null,
            headline: headline.trim() || null,
            // A half-typed year is just left out of the draft; submit validates it.
            year_established: parseYearEstablished(yearEstablished).value,
            website_url: websiteUrl.trim() || null,
            linkedin_url: linkedinUrl.trim() || null,
            about: about.trim(),
            culture_description: cultureDescription.trim(),
            typical_roles: typicalRoles.trim() || null,
            company_highlight: companyHighlight.trim() || null,
          },
          { onConflict: 'user_id' },
        )
    },
    [companyName, industry, companySize, country, headline, yearEstablished, websiteUrl, linkedinUrl, about, cultureDescription, typicalRoles, companyHighlight],
    { enabled: draftLoadedRef.current && !loading && !showWelcome && wasIncomplete },
  )

  function handleLogoChange(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setLogoError('')
    if (!LOGO_TYPES.includes(file.type)) {
      setLogoError('Please upload a PNG, JPG, WEBP, or SVG image.')
      return
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError('That image is over the 5MB limit.')
      return
    }
    setLogoFile(file)
    setLogoPreviewUrl(URL.createObjectURL(file))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    const yearCheck = parseYearEstablished(yearEstablished)
    if (yearCheck.error) {
      setError(yearCheck.error)
      yearInputRef.current?.focus()
      return
    }
    const trimmedLinkedin = linkedinUrl.trim()
    if (trimmedLinkedin && !/^https?:\/\//i.test(trimmedLinkedin)) {
      setError('LinkedIn URL must start with https:// or http://')
      linkedinInputRef.current?.focus()
      return
    }
    setSaving(true)
    try {
      // Same reasoning as loadProfile(): re-verify the current user right
      // before writing, rather than trusting AuthContext's cached `user`,
      // which could be stale by the time a candidate finishes this form.
      const { data: { user: freshUser }, error: userError } = await supabase.auth.getUser()
      if (userError || !freshUser) throw new Error(userError?.message || 'Your session has expired — please log in again.')

      let logoUrl = logoPreviewUrl && !logoFile ? logoPreviewUrl : undefined
      if (logoFile) {
        // No extension in the path — matches EditProfile.jsx's own fixed
        // path for the same file, so a later re-upload from either place
        // always overwrites the same object instead of orphaning it under
        // a different extension-suffixed key.
        const path = `${freshUser.id}/logo`
        const { error: uploadError } = await supabase.storage
          .from('company-logos')
          .upload(path, logoFile, { upsert: true, contentType: logoFile.type })
        if (uploadError) throw uploadError
        const { data } = supabase.storage.from('company-logos').getPublicUrl(path)
        logoUrl = `${data.publicUrl}?t=${Date.now()}`
      }

      const upsertPayload = {
        user_id: freshUser.id,
        company_name: companyName.trim(),
        industry: industry.trim(),
        company_size: companySize,
        country: country || null,
        headline: headline.trim() || null,
        year_established: yearCheck.value,
        website_url: websiteUrl.trim() || null,
        linkedin_url: linkedinUrl.trim() || null,
        about: about.trim(),
        culture_description: cultureDescription.trim(),
        typical_roles: typicalRoles.trim() || null,
        company_highlight: companyHighlight.trim() || null,
        onboarding_step: 2,
        ...(logoUrl !== undefined ? { logo_url: logoUrl } : {}),
        // Only stamped on first-time completion — this upsert also runs
        // whenever an already-onboarded employer edits their profile, and
        // the work-video nudge cron (api/cron/work-video-nudge.js) needs a
        // stable "when they finished onboarding" timestamp, not one that
        // keeps sliding forward on every edit.
        ...(wasIncomplete ? { onboarding_completed_at: new Date().toISOString() } : {}),
      }

      // Upsert rather than a plain update: loadProfile() should already have
      // created the row on mount, but this is a defensive fallback in case
      // that step ever failed to persist — a plain update would silently
      // affect zero rows in that case instead of surfacing an error.
      const { error: saveError } = await supabase
        .from('employer_profiles')
        .upsert(upsertPayload, { onConflict: 'user_id' })
      if (saveError) throw saveError
      discardCachedPages()

      if (wasIncomplete) {
        // freshUser, not the possibly-stale user from AuthContext — same
        // reasoning as every other write in this handler.
        notify('employer-welcome', { userId: freshUser.id })
        setJustCompleted(true)
        setSaving(false)
      } else {
        // An already-onboarded employer who came back here to edit a
        // field — back to the dashboard, not into the first-role flow as
        // if this were their initial setup.
        // Not resetting saving here — navigating away, so this component is
        // about to unmount.
        navigate('/employer/dashboard')
      }
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }

  async function handleDelete() {
    await deleteAccount()
    navigate('/?accountDeleted=1')
  }

  if (loading) return <PageLoading />

  if (justCompleted) {
    // Redirecting away in the effect above — render nothing rather than
    // flash the celebration screen for a frame first.
    if (justCompletedOnMountRef.current && !wasIncomplete) return null
    return <OnboardingCelebration />
  }

  if (showWelcome) {
    return <OnboardingWelcome onContinue={() => setShowWelcome(false)} />
  }

  const isValid = companyName.trim() && industry.trim() && about.trim()

  return (
    <div className="section">
      <div
        className="form-with-aside"
        style={{
          display: 'flex',
          gap: 48,
          maxWidth: 1000,
          margin: '0 auto',
          alignItems: 'flex-start',
        }}
      >
        <div style={{ flex: '1 1 420px', minWidth: 0 }}>
          <h1 style={{ fontSize: 28 }}>Tell us about your company</h1>
          <p style={{ marginTop: 8, color: 'var(--color-text-muted)', fontSize: 15 }}>
            This shows up on your roles and helps talent know who they'd be working with.
          </p>

          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 18, marginTop: 28 }}>
            <div className="field">
              <label htmlFor="company_name">Company name</label>
              <input
                id="company_name"
                className="input"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="Acme Inc."
                required
              />
            </div>
            <div className="field">
              <label htmlFor="industry">Industry</label>
              <input
                id="industry"
                className="input"
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                placeholder="Fintech"
                required
              />
            </div>
            <div className="field">
              <label htmlFor="company_size">Company size</label>
              <select
                id="company_size"
                className="input"
                value={companySize}
                onChange={(e) => setCompanySize(e.target.value)}
              >
                {COMPANY_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size} employees
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="country">Country</label>
              <input
                id="country"
                className="input"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="e.g. Bahrain"
              />
            </div>
            <div className="field">
              <label htmlFor="headline">Company headline (optional)</label>
              <input
                id="headline"
                className="input"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder="e.g. We're building the future of hiring"
                maxLength={100}
              />
            </div>
            <div className="field">
              <label htmlFor="year_established">Year Established (optional)</label>
              <input
                id="year_established"
                ref={yearInputRef}
                className="input"
                type="number"
                inputMode="numeric"
                value={yearEstablished}
                onChange={(e) => setYearEstablished(e.target.value.slice(0, 4))}
                placeholder="e.g. 2018"
              />
            </div>
            <div className="field">
              <label htmlFor="website_url">Website URL (optional)</label>
              <input
                id="website_url"
                className="input"
                type="url"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="https://acme.com"
              />
            </div>
            <div className="field">
              <label htmlFor="linkedin_url">LinkedIn Company Page (optional)</label>
              <input
                id="linkedin_url"
                ref={linkedinInputRef}
                className="input"
                type="text"
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                placeholder="https://linkedin.com/company/yourcompany"
              />
            </div>
            <div className="field">
              <label htmlFor="about">Short description of your company</label>
              <textarea
                id="about"
                className="input"
                rows={4}
                value={about}
                onChange={(e) => setAbout(e.target.value.slice(0, MAX_ABOUT_LENGTH))}
                placeholder="A brief intro to your company — shown on your public role pages."
                maxLength={MAX_ABOUT_LENGTH}
                required
              />
              <p style={{ marginTop: 4, fontSize: 12, color: 'var(--color-text-muted)' }}>
                {about.length}/{MAX_ABOUT_LENGTH}
              </p>
            </div>
            <div className="field">
              <label htmlFor="culture">Brief description of company culture (optional)</label>
              <textarea
                id="culture"
                className="input"
                rows={4}
                value={cultureDescription}
                onChange={(e) => setCultureDescription(e.target.value)}
                placeholder="What's it like to work here?"
              />
            </div>
            <div className="field">
              <label htmlFor="typical_roles">What kind of roles do you usually hire for? (optional)</label>
              <input
                id="typical_roles"
                className="input"
                value={typicalRoles}
                onChange={(e) => setTypicalRoles(e.target.value)}
                placeholder="e.g. designers, engineers, sales, operations"
              />
            </div>
            <div className="field">
              <label htmlFor="company_highlight">What makes your company a great place to work? (optional)</label>
              <input
                id="company_highlight"
                className="input"
                value={companyHighlight}
                onChange={(e) => setCompanyHighlight(e.target.value.slice(0, MAX_HIGHLIGHT_LENGTH))}
                placeholder="e.g. flat structure, fast growth, remote friendly"
                maxLength={MAX_HIGHLIGHT_LENGTH}
              />
              <p style={{ marginTop: 4, fontSize: 12, color: 'var(--color-text-muted)' }}>
                {companyHighlight.length}/{MAX_HIGHLIGHT_LENGTH}
              </p>
            </div>
            <div className="field">
              <label htmlFor="logo">Company logo (optional)</label>
              {logoPreviewUrl && (
                <img
                  src={logoPreviewUrl}
                  alt={companyName.trim() ? `${companyName.trim()} logo` : 'Company logo preview'}
                  style={{ width: 64, height: 64, objectFit: 'contain', borderRadius: 8, background: 'var(--color-bg-soft)', marginBottom: 8 }}
                />
              )}
              <input id="logo" type="file" accept={LOGO_TYPES.join(',')} onChange={handleLogoChange} />
              {logoError && <p className="form-error">{logoError}</p>}
            </div>
            {error && <p className="form-error">{error}</p>}
            <button className="btn btn-primary" type="submit" disabled={!isValid || saving} style={{ alignSelf: 'flex-start' }}>
              {saving ? 'Saving…' : 'Continue'}
            </button>
          </form>

          {!wasIncomplete && (
            <div style={{ marginTop: 48 }}>
              <h3 style={{ fontSize: 16, marginBottom: 12, color: '#d92d20' }}>Danger zone</h3>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ borderColor: '#d92d20', color: '#d92d20' }}
                onClick={() => setShowDeleteConfirm(true)}
              >
                Delete my account
              </button>
            </div>
          )}
        </div>

        <div
          className="decorative-aside"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            padding: 32,
          }}
        >
          <img src="/Boringstuff.PNG" alt="" style={{ width: '100%', maxWidth: 220 }} />
          <p style={{ marginTop: 16, fontSize: 14, color: 'var(--color-text-muted)' }}>
            Next up: post your first role and start meeting talent on video.
          </p>
        </div>
      </div>

      {showDeleteConfirm && (
        <ConfirmModal
          title="Delete your account?"
          message="Are you sure? Your profile, videos, and personal data will be removed. This cannot be undone."
          confirmLabel="Delete my account"
          onClose={() => setShowDeleteConfirm(false)}
          onConfirm={handleDelete}
        />
      )}
    </div>
  )
}
