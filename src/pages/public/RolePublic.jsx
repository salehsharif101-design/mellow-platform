import { useEffect, useState } from 'react'
import { useParams, useNavigate, Navigate, Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { notify } from '../../lib/notify.js'
import { useSeoMeta } from '../../lib/useSeoMeta.js'
import { formatDeadline, formatSalary, formatResponseRate, getCandidateStatusLabel } from '../../lib/roleFormat.js'
import VideoPlayCard from '../../components/VideoPlayCard.jsx'
import CompanyLinkIcons from '../../components/CompanyLinkIcons.jsx'
import ShareButton from '../../components/ShareButton.jsx'
import SaveRoleButton from '../../components/SaveRoleButton.jsx'
import PageLoading from '../../components/PageLoading.jsx'
import { discardCachedPages } from '../../lib/dashboardCache.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ROLE_SELECT =
  'id, title, location, role_type, description, what_matters, deadline, salary_min, salary_max, salary_currency, required_skills, work_style, status, employer_profiles(company_name, company_slug, logo_url, headline, linkedin_url, website_url, about, intro_video_url, intro_video_width, intro_video_height, user_id, is_visible)'

export default function RolePublic() {
  const { slug } = useParams()
  const navigate = useNavigate()
  const { user, userType, loading: authLoading } = useAuth()

  const [role, setRole] = useState(null)
  const [redirectSlug, setRedirectSlug] = useState(null)
  const [notFound, setNotFound] = useState(false)
  const [loading, setLoading] = useState(true)
  const [candidateId, setCandidateId] = useState(null)
  const [needsVideo, setNeedsVideo] = useState(false)
  const [checkingVideo, setCheckingVideo] = useState(false)
  const [applied, setApplied] = useState(false)
  const [appliedStatus, setAppliedStatus] = useState(null)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [responseLabel, setResponseLabel] = useState(null)
  const [savedEntryId, setSavedEntryId] = useState(null)

  const companyName = role?.employer_profiles?.company_name
  useSeoMeta({
    title: role ? `${role.title} at ${companyName} | Mellow` : undefined,
    description: role ? (role.description || `${role.title} at ${companyName} — apply on Mellow.`).slice(0, 200) : undefined,
    // Always the slug URL, even when this page was reached via an old
    // bookmarked UUID link — role only ever loads on the canonical slug
    // path (the UUID case sets redirectSlug and navigates away instead,
    // never populating role), so `slug` here is already the real one.
    canonicalUrl: role ? `${window.location.origin}/jobs/${slug}` : undefined,
  })

  useEffect(() => {
    async function load() {
      // No .eq('is_active', true) here — a paused or closed role should
      // still load (see the isUnavailable banner below) rather than read
      // as not found. RLS is what actually decides visibility now (see
      // migrations 0073/0074), same split as always: this query expresses
      // what the page wants, RLS enforces what's actually allowed.
      const { data, error: roleError } = await supabase
        .from('roles')
        .select(ROLE_SELECT)
        .eq('slug', slug)
        .maybeSingle()

      if (data && data.employer_profiles?.is_visible !== false) {
        setRole(data)
        setLoading(false)
        return
      }

      // Old UUID links should still resolve, redirected to the canonical slug URL.
      if (!roleError && UUID_RE.test(slug)) {
        const { data: bySlugLookup } = await supabase.from('roles').select('slug').eq('id', slug).maybeSingle()
        if (bySlugLookup?.slug) {
          setRedirectSlug(bySlugLookup.slug)
          setLoading(false)
          return
        }
      }

      setNotFound(true)
      setLoading(false)
    }
    load()
  }, [slug])

  useEffect(() => {
    if (!user || userType !== 'candidate' || !role) return

    async function loadCandidate() {
      const { data: candidate } = await supabase
        .from('candidate_profiles')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle()

      if (!candidate) return
      setCandidateId(candidate.id)

      const { data: existing } = await supabase
        .from('applications')
        .select('id, status')
        .eq('candidate_id', candidate.id)
        .eq('role_id', role.id)
        .maybeSingle()

      if (existing) {
        setApplied(true)
        setAppliedStatus(existing.status)
      }

      const { data: savedRow } = await supabase
        .from('saved_roles')
        .select('id')
        .eq('candidate_id', candidate.id)
        .eq('role_id', role.id)
        .maybeSingle()

      if (savedRow) setSavedEntryId(savedRow.id)
    }
    loadCandidate()
  }, [user, userType, role])

  async function toggleSave() {
    if (!candidateId || !role) return
    if (savedEntryId) {
      const { error: deleteError } = await supabase.from('saved_roles').delete().eq('id', savedEntryId)
      if (!deleteError) {
        discardCachedPages()
        setSavedEntryId(null)
      }
      return
    }
    const { data, error: insertError } = await supabase
      .from('saved_roles')
      .insert({
        candidate_id: candidateId,
        role_id: role.id,
        role_title: role.title,
        company_name: role.employer_profiles?.company_name || null,
      })
      .select('id')
      .single()
    if (!insertError) {
      discardCachedPages()
      setSavedEntryId(data.id)
    }
  }

  useEffect(() => {
    if (!role?.id) return
    // Only a genuine candidate visit counts — matches CompanyProfile.jsx's
    // identical restriction on company_views, so an employer previewing
    // their own (or anyone else's) role page can't inflate the view count
    // that feeds their own view-to-apply conversion metric. Fire-and-forget
    // — a failed view count shouldn't affect the page.
    if (authLoading || userType !== 'candidate') return
    supabase.rpc('increment_role_view', { role_id: role.id }).then(() => {})
  }, [role?.id, authLoading, userType])

  useEffect(() => {
    const targetUserId = role?.employer_profiles?.user_id
    if (!targetUserId) return
    supabase
      .rpc('employer_avg_response_hours', { target_user_id: targetUserId })
      .maybeSingle()
      .then(({ data }) => {
        if (data) setResponseLabel(formatResponseRate(data.avg_hours, data.response_count))
      })
  }, [role])

  async function handleApply() {
    if (!candidateId || !role) return
    setError('')
    setApplying(true)
    const { data, error: insertError } = await supabase
      .from('applications')
      .insert({ candidate_id: candidateId, role_id: role.id, status: 'applied' })
      .select()
      .single()
    if (insertError) {
      setError(insertError.message)
    } else {
      discardCachedPages()
      setApplied(true)
      setAppliedStatus(data.status)
      notify('application-notification', { applicationId: data.id })
    }
    setApplying(false)
  }

  async function handleCta() {
    if (!authLoading && user && userType === 'candidate') {
      // Checked fresh here rather than relying on state loaded when the
      // page mounted — a candidate can remove their video (in another tab,
      // or after coming back to a page they'd left open) without this
      // component re-rendering, so the check has to hit the DB at the
      // moment they actually click Apply. Only candidate_profiles.intro_video_url
      // counts here — candidate_videos (work videos) is a separate table and
      // is never consulted, intentionally.
      setCheckingVideo(true)
      const { data: candidate, error: candidateError } = await supabase
        .from('candidate_profiles')
        .select('intro_video_url')
        .eq('user_id', user.id)
        .maybeSingle()
      setCheckingVideo(false)

      const introVideoUrl = candidate?.intro_video_url
      const missingVideo = introVideoUrl === null || introVideoUrl === undefined || introVideoUrl.trim() === ''
      if (missingVideo) {
        setNeedsVideo(true)
        return
      }
      setNeedsVideo(false)
      handleApply()
      return
    }
    // A logged-in non-candidate (e.g. an employer previewing their own
    // role) lands here too — sent to the candidate signup flow rather than
    // the generic account-type chooser, since applying is what got them here.
    navigate('/signup?type=candidate')
  }

  if (loading) return <PageLoading />

  if (redirectSlug) {
    return <Navigate to={`/jobs/${redirectSlug}`} replace />
  }

  if (notFound) {
    return (
      <div className="section" style={{ textAlign: 'center' }}>
        <img src="/Collaborate.PNG" alt="" style={{ width: '100%', maxWidth: 220, margin: '0 auto', display: 'block' }} />
        <h1 style={{ fontSize: 32, marginTop: 28 }}>Role not found</h1>
        <p style={{ marginTop: 10, color: 'var(--color-text-muted)' }}>
          This role may have closed or the link may be incorrect.
        </p>
      </div>
    )
  }

  const employer = role.employer_profiles
  const isPaused = role.status === 'paused'
  const isClosed = role.status === 'closed'
  const isUnavailable = isPaused || isClosed
  const roleTypeLabel = role.role_type ? role.role_type[0].toUpperCase() + role.role_type.slice(1).replace('-', ' ') : null
  const deadlineLabel = formatDeadline(role.deadline)
  const salaryLabel = formatSalary(role)

  const ctaLabel = checkingVideo
    ? 'Checking…'
    : applying
      ? 'Applying…'
      : applied
        ? 'Applied'
        : 'Apply with Mellow video'

  const applyButton = (
    <button
      type="button"
      className={`btn ${applied ? 'btn-ghost' : 'btn-primary'} role-public-apply-btn`}
      disabled={applied || applying || checkingVideo}
      onClick={handleCta}
    >
      {ctaLabel}
    </button>
  )

  return (
    <div className="section">
      <div style={{ maxWidth: 760, margin: '0 auto' }}>
        <div className="profile-card">
          {userType === 'candidate' && candidateId && (
            <div className="profile-hero-actions">
              <SaveRoleButton saved={Boolean(savedEntryId)} onToggle={toggleSave} size={19} />
            </div>
          )}

          {isUnavailable && (
            <div
              className="card"
              style={{ padding: '14px 20px', background: '#FFF8E5', border: '1px solid #F5D889', marginBottom: 20 }}
            >
              <p style={{ fontSize: 14, fontWeight: 700, color: '#8a5a00' }}>
                {isPaused
                  ? 'This position is temporarily paused. Check back soon.'
                  : 'This position is no longer accepting applications.'}
              </p>
            </div>
          )}

          <h1 style={{ fontSize: 28 }}>{role.title}</h1>

          {employer?.company_name && (
            <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 12 }}>
              {employer.logo_url && (
                employer.company_slug ? (
                  <Link to={`/company/${employer.company_slug}`} style={{ flexShrink: 0 }}>
                    <img
                      src={employer.logo_url}
                      alt={employer.company_name}
                      style={{ width: 40, height: 40, objectFit: 'contain', borderRadius: 8, background: 'var(--color-bg-soft)' }}
                    />
                  </Link>
                ) : (
                  <img
                    src={employer.logo_url}
                    alt={employer.company_name}
                    style={{ width: 40, height: 40, objectFit: 'contain', borderRadius: 8, background: 'var(--color-bg-soft)', flexShrink: 0 }}
                  />
                )
              )}
              <p style={{ fontSize: 15, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {employer.company_slug ? (
                  <Link to={`/company/${employer.company_slug}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                    {employer.company_name}
                  </Link>
                ) : (
                  employer.company_name
                )}
                <span className="profile-header-icons">
                  <CompanyLinkIcons
                    linkedinUrl={employer.linkedin_url}
                    websiteUrl={employer.website_url}
                    label={employer.company_name}
                    size={15}
                    gap={12}
                    tight
                  />
                  <ShareButton url={`${window.location.origin}/jobs/${slug}`} label="Share role" tight />
                </span>
              </p>
            </div>
          )}

          {employer?.headline && (
            <p style={{ marginTop: 12, fontSize: 18, fontWeight: 600, color: 'var(--color-text)', lineHeight: 1.5 }}>
              {employer.headline}
            </p>
          )}

          {responseLabel && (
            <p style={{ marginTop: 8, fontSize: 13, color: 'var(--color-primary)', fontWeight: 600 }}>{responseLabel}</p>
          )}

          {applied && appliedStatus && (
            <div
              className="card"
              style={{ marginTop: 20, padding: '12px 18px', background: '#EEF4FF', border: 'none' }}
            >
              <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-primary)' }}>
                You applied to this role — Status: {getCandidateStatusLabel(appliedStatus)}
              </p>
            </div>
          )}

          <div className="profile-tag-row" style={{ marginTop: 20 }}>
            {role.location && <span className="tag">{role.location}</span>}
            {roleTypeLabel && <span className="tag">{roleTypeLabel}</span>}
            {role.work_style && <span className="tag">{role.work_style}</span>}
            {salaryLabel && <span className="tag">{salaryLabel}</span>}
            {deadlineLabel && <span className="tag">Apply by {deadlineLabel}</span>}
          </div>

          {employer?.intro_video_url && (
            <div style={{ marginTop: 28 }}>
              <h2 style={{ fontSize: 16, marginBottom: 12 }}>Meet the team</h2>
              <VideoPlayCard
                url={employer.intro_video_url}
                format="auto"
                width={employer.intro_video_width}
                height={employer.intro_video_height}
              />
            </div>
          )}

          {role.description && (
            <div style={{ marginTop: 28 }}>
              <h2 style={{ fontSize: 20, marginBottom: 12 }}>About this role</h2>
              <p style={{ fontSize: 16, lineHeight: 1.7, color: 'var(--color-text)' }}>{role.description}</p>
            </div>
          )}

          {role.required_skills?.length > 0 && (
            <div style={{ marginTop: 24 }}>
              <h2 style={{ fontSize: 18, marginBottom: 12 }}>Skills required</h2>
              <div className="profile-tag-row">
                {role.required_skills.map((skill) => (
                  <span key={skill} className="tag">
                    {skill}
                  </span>
                ))}
              </div>
            </div>
          )}

          {role.what_matters && (
            <p style={{ marginTop: 20, fontSize: 14, color: 'var(--color-text-muted)' }}>
              <strong style={{ color: 'var(--color-text)' }}>What matters most: </strong>
              {role.what_matters}
            </p>
          )}

          {!isUnavailable && needsVideo && (
            <div
              className="card"
              style={{ marginTop: 20, padding: '16px 20px', background: '#fff4e5', border: 'none' }}
            >
              <p style={{ fontSize: 14, fontWeight: 600 }}>
                Please add your profile video before applying. Employers want to meet you first.
              </p>
              <Link to="/profile/edit#video-section" className="btn btn-primary" style={{ marginTop: 12, display: 'inline-flex' }}>
                Add your profile video
              </Link>
            </div>
          )}

          {!isUnavailable && error && <p className="form-error" style={{ marginTop: 16 }}>{error}</p>}

          {!isUnavailable && <div style={{ marginTop: 28, display: 'flex', justifyContent: 'center' }}>{applyButton}</div>}
        </div>
      </div>
    </div>
  )
}
