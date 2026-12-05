import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { useNotifications } from '../../context/NotificationContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { notify } from '../../lib/notify.js'
import { getCandidateStatusLabel, roleMatchesCandidate, daysUntil } from '../../lib/roleFormat.js'
import { getCachedDashboard, setCachedDashboard, cacheStamp, discardCachedPages } from '../../lib/dashboardCache.js'
import AddWorkVideoModal from '../../components/AddWorkVideoModal.jsx'
import DashboardSkeleton from '../../components/DashboardSkeleton.jsx'
import CompanyAvatar from '../../components/CompanyAvatar.jsx'

// Matches NotificationContext's poll interval so the pipeline cards' New
// counts stay current even if the candidate leaves this tab open.
const POLL_MS = 30000
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

function groupBySender(messages) {
  const map = new Map()
  for (const m of messages) {
    if (!map.has(m.sender_id)) map.set(m.sender_id, [])
    map.get(m.sender_id).push(m)
  }
  return map
}

const PROFILE_STRENGTH_CHECKS = [
  { key: 'intro_video', label: 'Intro video uploaded', anchor: '#video-section', tip: 'Add your intro video so employers can meet you.' },
  { key: 'work_video', label: 'At least one work video added', anchor: '#work-videos-section', tip: 'Add a work video to stand out more.' },
  { key: 'skills', label: 'Skills filled in', anchor: '#skills-section', tip: 'Add a few skills so the right roles find you.' },
  { key: 'bio', label: 'Bio complete', anchor: '#basics-section', tip: 'Write a short bio to help employers get to know you.' },
  { key: 'languages', label: 'Languages added', anchor: '#languages-section', tip: 'Add the languages you speak so employers know how you can communicate.' },
  { key: 'linkedin', label: 'LinkedIn added', anchor: '#links-section', tip: 'Add your LinkedIn to build more trust with employers.' },
  { key: 'education', label: 'Education added', anchor: '#education-section', tip: 'Add your education to round out your profile.' },
  { key: 'photo', label: 'Profile photo uploaded', anchor: '#avatar-section', tip: 'Add a profile photo — profiles with photos get more attention.' },
  { key: 'nationality', label: 'Nationality added', anchor: '#basics-section', tip: 'Add your nationality to round out your profile.' },
  { key: 'website', label: 'Portfolio or website added', anchor: '#links-section', tip: 'Add your portfolio or website so employers can see more of your work.' },
  // hideWhenComplete: unlike every other check above (which keeps showing a
  // checked-off row once done), there's nothing more to nudge once a
  // candidate has a meeting link — the row disappears entirely rather
  // than sitting there permanently checked.
  {
    key: 'calendly',
    label: 'Meeting link added',
    anchor: '#links-section',
    tip: 'Add your booking link so employers can schedule a meeting with you.',
    hideWhenComplete: true,
  },
]

export default function CandidateDashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { clearDashboardBadges } = useNotifications()
  const clearDashboardBadgesRef = useRef(clearDashboardBadges)
  clearDashboardBadgesRef.current = clearDashboardBadges

  const cacheKey = user ? `candidate:${user.id}` : null
  const cached = cacheKey ? getCachedDashboard(cacheKey) : null

  const [profile, setProfile] = useState(cached?.profile ?? null)
  const [applications, setApplications] = useState(cached?.applications ?? [])
  const [views, setViews] = useState(cached?.views ?? null) // null = unavailable, [] = none yet
  const [shortlistCount, setShortlistCount] = useState(cached?.shortlistCount ?? null) // null = unavailable
  const [workVideoCount, setWorkVideoCount] = useState(cached?.workVideoCount ?? null) // null = unknown yet
  const [messagesReceivedCount, setMessagesReceivedCount] = useState(cached?.messagesReceivedCount ?? 0)
  const [feedItems, setFeedItems] = useState(cached?.feedItems ?? [])
  const [standingNudges, setStandingNudges] = useState(cached?.standingNudges ?? [])
  // Only a genuinely cold load (nothing cached yet from an earlier visit
  // this session) shows the skeleton — a return visit renders the cached
  // data immediately while load() quietly refreshes it in the background.
  const [loading, setLoading] = useState(!cached)
  const [togglingVisibility, setTogglingVisibility] = useState(false)
  const [showAddVideo, setShowAddVideo] = useState(false)
  // localStorage (not sessionStorage) and keyed per-user, so a dismissal is
  // permanent — it survives a sign-out/sign-in on this browser, unlike the
  // sessionStorage-backed nudges above — while still not leaking into a
  // different account that later signs in on the same browser.
  const [strengthDismissed, setStrengthDismissed] = useState(
    () => user?.id && localStorage.getItem(`mellow_strength_dismissed_${user.id}`) === '1',
  )
  // Same per-user, permanent-dismissal pattern as strengthDismissed above.
  const [workVideoNudgeDismissed, setWorkVideoNudgeDismissed] = useState(
    () => user?.id && localStorage.getItem(`mellow_work_video_nudge_dismissed_${user.id}`) === '1',
  )
  // Same idea, but per saved-role deadline nudge rather than a single flag —
  // a candidate can have several saved roles closing soon at once, and
  // dismissing one shouldn't hide the others. Stored as a JSON array of
  // nudge ids (`deadline-${savedRowId}`) rather than one boolean per key,
  // so there's a single localStorage entry to read/write instead of one per
  // saved role.
  const [dismissedDeadlineIds, setDismissedDeadlineIds] = useState(() => {
    if (!user?.id) return []
    try {
      return JSON.parse(localStorage.getItem(`mellow_dismissed_deadline_nudges_${user.id}`)) || []
    } catch {
      return []
    }
  })
  // Frozen on first load — see the employer dashboard's identical pattern.
  // Without this, the 30s poll re-reads last_viewed_dashboard_at *after*
  // clearDashboardBadges() has already overwritten it, collapsing the
  // feed's "since" window to almost nothing on every subsequent poll.
  const sinceMsRef = useRef(null)
  // Guards clearDashboardBadges() to fire exactly once per mount, same as
  // sinceMsRef above — but this one is checked and set at the END of load(),
  // not derived from sinceMsRef itself, since the whole point of moving the
  // call is to stop it firing at the same instant sinceMs is computed (see
  // below).
  const hasClearedBadgeRef = useRef(false)

  // Re-reads in case user.id wasn't available yet at the lazy useState
  // initializer above (e.g. a fast client-side navigation into this page).
  useEffect(() => {
    if (!user?.id) return
    setStrengthDismissed(localStorage.getItem(`mellow_strength_dismissed_${user.id}`) === '1')
    setWorkVideoNudgeDismissed(localStorage.getItem(`mellow_work_video_nudge_dismissed_${user.id}`) === '1')
    try {
      setDismissedDeadlineIds(JSON.parse(localStorage.getItem(`mellow_dismissed_deadline_nudges_${user.id}`)) || [])
    } catch {
      setDismissedDeadlineIds([])
    }
  }, [user?.id])

  function dismissStrength() {
    if (!user?.id) return
    localStorage.setItem(`mellow_strength_dismissed_${user.id}`, '1')
    setStrengthDismissed(true)
  }

  function dismissWorkVideoNudge() {
    if (!user?.id) return
    localStorage.setItem(`mellow_work_video_nudge_dismissed_${user.id}`, '1')
    setWorkVideoNudgeDismissed(true)
  }

  function dismissDeadlineNudge(id) {
    if (!user?.id) return
    setDismissedDeadlineIds((prev) => {
      const next = [...prev, id]
      localStorage.setItem(`mellow_dismissed_deadline_nudges_${user.id}`, JSON.stringify(next))
      return next
    })
  }

  useEffect(() => {
    if (!user) return

    async function load() {
      const stamp = cacheStamp()
      // The candidate profile and the received-messages list don't depend
      // on each other, so they're fetched together rather than one after
      // another.
      const [candidateResult, allMessagesResult] = await Promise.all([
        supabase.from('candidate_profiles').select('*').eq('user_id', user.id).maybeSingle(),
        supabase.from('messages').select('id, sender_id, sent_at').eq('recipient_id', user.id).order('sent_at', { ascending: false }),
      ])

      const candidate = candidateResult.data
      if (!candidate) {
        setLoading(false)
        return
      }

      // Scenario 1 of the welcome email: fires the first time a candidate
      // with a fully live profile lands on their dashboard. Re-verified
      // server-side (api/email.js's candidate-welcome case checks is_live
      // and welcome_email_sent itself) rather than trusted from here — a
      // second trigger, the daily api/cron/welcome-email-nudge.js, covers
      // anyone who confirms their email but never makes it back this far.
      if (candidate.is_live && !candidate.welcome_email_sent) {
        notify('candidate-welcome', { candidateId: candidate.id })
      }

      const allMessages = allMessagesResult.data || []
      const messagesReceivedTotal = allMessages.length

      // "Since last visit," capped to the last 7 days regardless of how
      // long it's actually been. Frozen after the first load — see
      // sinceMsRef above. clearDashboardBadges() (which overwrites
      // last_viewed_dashboard_at to now) deliberately does NOT fire here
      // anymore — it fires once, at the very end of load(), only after the
      // feed's items have actually been fetched and set into state (see
      // hasClearedBadgeRef below). Stamping "now" this early, before any of
      // the queries below have even run, marked the visit as seen before
      // the candidate had actually seen the loaded feed, which is what let
      // the "since" window drift from what was really shown.
      if (sinceMsRef.current === null) {
        const sevenDaysAgoMs = Date.now() - SEVEN_DAYS_MS
        const lastViewedMs = candidate.last_viewed_dashboard_at ? new Date(candidate.last_viewed_dashboard_at).getTime() : 0
        sinceMsRef.current = Math.max(sevenDaysAgoMs, lastViewedMs)
      }
      const sinceMs = sinceMsRef.current
      const sinceIso = new Date(sinceMs).toISOString()

      // Everything below only needs candidate.id (or sinceIso, now known),
      // not each other's results, so they all go out in one batch instead
      // of one round trip at a time. The shortlist query fetches every row
      // (rather than a separate head-count query) since the total count and
      // the "since last visit" feed items both come out of the same set.
      const [appsResult, viewsResult, videoCountResult, shortlistRowsResult, recentRolesResult, savedRowsResult, newQuestionsResult] = await Promise.all([
        supabase
          .from('applications')
          .select(
            'id, status, status_changed_at, applied_at, viewed_at, role_id, roles(id, slug, title, status, status_changed_at, employer_id, employer_profiles(company_name, user_id, logo_url, company_slug))',
          )
          .eq('candidate_id', candidate.id)
          .order('applied_at', { ascending: false }),
        supabase.from('profile_views').select('viewed_at, viewer_id').eq('candidate_id', candidate.id).order('viewed_at', { ascending: false }),
        supabase.from('candidate_videos').select('id', { count: 'exact', head: true }).eq('candidate_id', candidate.id),
        supabase
          .from('shortlists')
          .select('id, employer_id, role_id, created_at, employer_profiles(company_name)')
          .eq('candidate_id', candidate.id)
          .order('created_at', { ascending: false }),
        supabase
          .from('roles')
          .select('id, slug, title, created_at, employer_id, required_skills, employer_profiles(company_name, typical_roles)')
          .eq('is_active', true)
          .gt('created_at', sinceIso)
          .order('created_at', { ascending: false }),
        supabase
          .from('saved_roles')
          .select('id, roles(id, slug, title, deadline, is_active, status, status_changed_at, employer_profiles(company_name))')
          .eq('candidate_id', candidate.id),
        supabase
          .from('video_questions')
          .select('id, answer_token, asked_at, roles(title), employer_profiles(company_name)')
          .eq('candidate_id', candidate.id)
          .gt('asked_at', sinceIso),
      ])

      const apps = appsResult.data || []
      const viewRows = viewsResult.data
      const workVideoTotal = videoCountResult.count || 0
      const shortlistRows = shortlistRowsResult.data || []
      const recentRoles = recentRolesResult.data || []
      const savedRows = savedRowsResult.data || []

      const items = []

      // Application submitted confirmations since last visit.
      apps
        .filter((a) => a.applied_at && new Date(a.applied_at).getTime() > sinceMs)
        .forEach((a) => {
          items.push({
            id: `applied-${a.id}`,
            text: `You applied to ${a.roles?.title} at ${a.roles?.employer_profiles?.company_name}`,
            link: '/applications',
            timestamp: a.applied_at,
          })
        })

      // Application status updates (moved to Reviewing, Shortlisted, or
      // Rejected — shown to candidates as "Not selected", see
      // getCandidateStatusLabel).
      apps
        .filter(
          (a) => a.status_changed_at && new Date(a.status_changed_at).getTime() > sinceMs && ['reviewing', 'shortlisted', 'rejected'].includes(a.status),
        )
        .forEach((a) => {
          items.push({
            id: `status-${a.id}`,
            text: `Your application for ${a.roles?.title} at ${a.roles?.employer_profiles?.company_name} is now ${getCandidateStatusLabel(a.status)}`,
            link: '/applications',
            timestamp: a.status_changed_at,
          })
        })

      // A role the candidate applied to getting paused or closed since
      // last visit — keeps them from having to notice this on their own,
      // e.g. by re-visiting the role page and seeing the new banner
      // there. roles.status_changed_at (migration 0074) mirrors
      // applications.status_changed_at's own trigger-maintained pattern.
      apps
        .filter(
          (a) =>
            a.roles?.status_changed_at &&
            new Date(a.roles.status_changed_at).getTime() > sinceMs &&
            ['paused', 'closed'].includes(a.roles?.status),
        )
        .forEach((a) => {
          items.push({
            id: `role-status-${a.id}`,
            text: `The role you applied to at ${a.roles?.employer_profiles?.company_name} has been ${a.roles.status}`,
            link: '/applications',
            timestamp: a.roles.status_changed_at,
          })
        })

      // A role reopening (paused/closed -> open) since last visit, for a
      // candidate who applied to it. status_changed_at only ever gets set
      // by an actual status change (never on insert), so a role that's
      // simply always been open never matches here — this only fires for
      // a genuine reopen event, not every already-open role a candidate
      // happens to have applied to.
      const reopenedRoleIdsNotifiedViaApplication = new Set()
      apps
        .filter(
          (a) =>
            a.roles?.status === 'open' &&
            a.roles?.status_changed_at &&
            new Date(a.roles.status_changed_at).getTime() > sinceMs,
        )
        .forEach((a) => {
          reopenedRoleIdsNotifiedViaApplication.add(a.role_id)
          items.push({
            id: `role-reopened-applied-${a.id}`,
            text: `A role you applied to at ${a.roles?.employer_profiles?.company_name} is open again`,
            link: `/jobs/${a.roles?.slug}`,
            timestamp: a.roles.status_changed_at,
          })
        })

      // Same reopen signal, for a candidate who only saved the role
      // (never applied) — skipped when the applied-role case above
      // already covers the same role, so reopening once doesn't produce
      // two feed cards for one candidate who both saved and applied.
      savedRows
        .filter(
          (s) =>
            s.roles?.status === 'open' &&
            s.roles?.status_changed_at &&
            new Date(s.roles.status_changed_at).getTime() > sinceMs &&
            !reopenedRoleIdsNotifiedViaApplication.has(s.roles.id),
        )
        .forEach((s) => {
          items.push({
            id: `role-reopened-saved-${s.id}`,
            text: `A role you saved at ${s.roles?.employer_profiles?.company_name} is open again`,
            link: `/jobs/${s.roles?.slug}`,
            timestamp: s.roles.status_changed_at,
          })
        })

      // An employer moving an application to "Shortlisted" (the status
      // block above) also upserts a row into this same shortlists table in
      // the same request (see RoleApplicants.jsx's syncShortlist) — without
      // this, that one action produced two unrelated-looking feed cards
      // for a role-scoped shortlist. A general shortlist from the Talent
      // Feed (role_id null) has no matching application, so it's never
      // suppressed.
      const recentlyShortlistedStatusKeys = new Set(
        apps
          .filter(
            (a) => a.status === 'shortlisted' && a.status_changed_at && new Date(a.status_changed_at).getTime() > sinceMs,
          )
          .map((a) => `${a.roles?.employer_id}:${a.role_id}`),
      )

      // Shortlist notifications since last visit — added to an employer's
      // personal shortlist, independent of any specific application. Links
      // to the shortlisted-by list itself, not the applications list, since
      // a shortlist entry isn't necessarily tied to any one application.
      shortlistRows
        .filter((s) => new Date(s.created_at).getTime() > sinceMs)
        .filter((s) => !(s.role_id && recentlyShortlistedStatusKeys.has(`${s.employer_id}:${s.role_id}`)))
        .forEach((s) => {
          items.push({
            id: `shortlist-${s.id}`,
            text: `You were shortlisted by ${s.employer_profiles?.company_name || 'an employer'}`,
            link: '/shortlisted',
            timestamp: s.created_at,
          })
        })

      // Employers who viewed the profile since last visit.
      const newViews = (viewRows || []).filter((v) => v.viewer_id && new Date(v.viewed_at).getTime() > sinceMs)
      const viewerIds = [...new Set(newViews.map((v) => v.viewer_id))]

      // Messages received since last visit.
      const newMessages = allMessages.filter((m) => new Date(m.sent_at).getTime() > sinceMs)
      const bySender = groupBySender(newMessages)
      const senderIds = [...bySender.keys()]

      // Profile-viewer names/slugs and message-sender names both come from
      // employer_profiles, keyed the same way — one combined lookup covers
      // both instead of two separate ones.
      const employerIdsToLookUp = [...new Set([...viewerIds, ...senderIds])]
      let nameByEmployerUserId = {}
      let slugByEmployerUserId = {}
      if (employerIdsToLookUp.length > 0) {
        const { data: employerRows } = await supabase
          .from('employer_profiles')
          .select('user_id, company_name, company_slug')
          .in('user_id', employerIdsToLookUp)
        nameByEmployerUserId = Object.fromEntries((employerRows || []).map((e) => [e.user_id, e.company_name]))
        slugByEmployerUserId = Object.fromEntries((employerRows || []).map((e) => [e.user_id, e.company_slug]))
      }

      if (viewerIds.length > 0) {
        const latestByViewer = new Map()
        newViews.forEach((v) => {
          const existing = latestByViewer.get(v.viewer_id)
          if (!existing || v.viewed_at > existing) latestByViewer.set(v.viewer_id, v.viewed_at)
        })
        latestByViewer.forEach((timestamp, viewerId) => {
          // Links to the viewing employer's own company page — not the
          // candidate's profile, which is what they're already looking at.
          const slug = slugByEmployerUserId[viewerId]
          items.push({
            id: `view-${viewerId}`,
            text: `${nameByEmployerUserId[viewerId] || 'An employer'} viewed your profile`,
            link: slug ? `/company/${slug}` : '/profile-views',
            timestamp,
          })
        })
      }

      if (bySender.size > 0) {
        bySender.forEach((msgs, senderId) => {
          items.push({
            id: `msg-${senderId}`,
            text: msgs.length === 1
              ? `New message from ${nameByEmployerUserId[senderId] || 'an employer'}`
              : `${msgs.length} new messages from ${nameByEmployerUserId[senderId] || 'an employer'}`,
            link: '/messages',
            timestamp: msgs[0].sent_at,
          })
        })
      }

      // New roles posted in the last 7 days — either matching the
      // candidate's skills/title, or from an employer they previously
      // applied to (the "one-tap reapply" nudge). A role that qualifies for
      // both gets the reapply phrasing, since that's the stronger signal.
      const appliedEmployerIds = new Set(apps.map((a) => a.roles?.employer_id).filter(Boolean))
      recentRoles.forEach((role) => {
        if (appliedEmployerIds.has(role.employer_id)) {
          items.push({
            id: `reapply-${role.id}`,
            text: `A company you applied to before has posted a new role — ${role.title} at ${role.employer_profiles?.company_name}`,
            link: `/jobs/${role.slug}`,
            timestamp: role.created_at,
          })
        } else if (roleMatchesCandidate(role, candidate.skills, candidate.job_title)) {
          items.push({
            id: `match-${role.id}`,
            text: `New role matching your skills — ${role.title} at ${role.employer_profiles?.company_name}`,
            link: `/jobs/${role.slug}`,
            timestamp: role.created_at,
          })
        }
      })

      // Video questions received since last visit.
      ;(newQuestionsResult.data || []).forEach((q) => {
        const companyName = q.employer_profiles?.company_name || 'An employer'
        items.push({
          id: `question-${q.id}`,
          text: `${companyName} sent you a question about ${q.roles?.title || 'your application'}`,
          link: `/answer-question/${q.answer_token}`,
          timestamp: q.asked_at,
          // Opens in a new tab (see feedItems.map below) rather than the
          // usual navigate() — answering takes the candidate away from
          // this feed entirely (a whole recording flow), and this way they
          // don't lose their place in it just to go answer a question.
          openInNewTab: true,
        })
      })

      // Standing reminders — a forward-looking alert and a profile-
      // completion nudge, neither a log of something that already
      // happened, so they're kept out of `items`'s real "since last visit"
      // recency sort entirely (stamping them with the current time just to
      // slot them into that sort made them permanently outrank genuinely
      // new activity, every single load) and rendered in their own fixed
      // section instead.
      const standingNudges = []

      // A saved role the candidate has already applied to doesn't need a
      // "closes soon" nudge — they've already acted on it, so the reminder
      // has nothing left to prompt.
      const appliedRoleIds = new Set(apps.map((a) => a.role_id).filter(Boolean))

      savedRows.forEach((s) => {
        const role = s.roles
        if (!role || !role.is_active || !role.deadline) return
        if (appliedRoleIds.has(role.id)) return
        const days = daysUntil(role.deadline)
        if (days !== null && days >= 0 && days <= 3) {
          standingNudges.push({
            id: `deadline-${s.id}`,
            text: `Your saved role "${role.title}" closes in ${days} day${days === 1 ? '' : 's'}`,
            link: `/jobs/${role.slug}`,
          })
        }
      })

      if (shortlistRows.length > 0 && !candidate.calendly_url) {
        standingNudges.push({
          id: 'calendly-nudge',
          text: 'You have been shortlisted. Add your meeting link so the employer can book a meeting with you.',
          link: '/profile/edit#calendly-field',
        })
      }

      items.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))

      // Distinct employers, not raw rows — one employer can produce two
      // shortlist rows for the same candidate (once generally from the
      // Talent Feed, once for a specific role from an applicant list),
      // which read as "shortlisted twice" even though it's the same
      // employer's interest either way.
      const uniqueShortlistEmployerCount = new Set(shortlistRows.map((s) => s.employer_id)).size

      setProfile(candidate)
      setApplications(apps)
      if (!viewsResult.error) setViews(viewRows)
      setWorkVideoCount(workVideoTotal)
      if (!shortlistRowsResult.error) setShortlistCount(uniqueShortlistEmployerCount)
      setMessagesReceivedCount(messagesReceivedTotal)
      setFeedItems(items)
      setStandingNudges(standingNudges)
      setLoading(false)

      // Only now — after the feed above has actually been fetched and
      // handed to setFeedItems — is this visit truly "seen." Guarded
      // separately from sinceMsRef since by this point that ref is already
      // non-null; this one's job is purely "once per mount."
      if (!hasClearedBadgeRef.current) {
        hasClearedBadgeRef.current = true
        clearDashboardBadgesRef.current()
      }

      if (cacheKey) {
        setCachedDashboard(cacheKey, {
          profile: candidate,
          applications: apps,
          views: viewsResult.error ? null : viewRows,
          shortlistCount: shortlistRowsResult.error ? null : uniqueShortlistEmployerCount,
          workVideoCount: workVideoTotal,
          messagesReceivedCount: messagesReceivedTotal,
          feedItems: items,
          standingNudges,
        }, stamp)
      }
    }

    load()
    const interval = setInterval(load, POLL_MS)
    return () => clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  if (loading) return <DashboardSkeleton />

  if (!profile) {
    return (
      <div className="section">
        <p>
          You haven't started your profile yet. <Link to="/onboarding">Start now →</Link>
        </p>
      </div>
    )
  }

  async function toggleVisibility() {
    setTogglingVisibility(true)
    const { data } = await supabase
      .from('candidate_profiles')
      .update({ is_open_to_opportunities: !isOpen })
      .eq('id', profile.id)
      .select()
      .single()
    if (data) {
      discardCachedPages()
      setProfile(data)
    }
    setTogglingVisibility(false)
  }

  const isOpen = profile.is_open_to_opportunities !== false

  const strengthChecks = PROFILE_STRENGTH_CHECKS.map((check) => {
    let complete = false
    if (check.key === 'intro_video') complete = Boolean(profile.intro_video_url)
    else if (check.key === 'work_video') complete = (workVideoCount || 0) > 0
    else if (check.key === 'skills') complete = (profile.skills?.length || 0) > 0
    else if (check.key === 'bio') complete = Boolean(profile.bio)
    else if (check.key === 'linkedin') complete = Boolean(profile.linkedin_url)
    else if (check.key === 'education') complete = Boolean(profile.education_level || profile.institution_name)
    else if (check.key === 'photo') complete = Boolean(profile.avatar_url)
    else if (check.key === 'nationality') complete = Boolean(profile.nationality)
    else if (check.key === 'languages') complete = (profile.languages?.length || 0) > 0
    else if (check.key === 'website') complete = Boolean(profile.website_url)
    else if (check.key === 'calendly') complete = Boolean(profile.calendly_url)
    return { ...check, complete }
  })
  const completedCount = strengthChecks.filter((c) => c.complete).length
  const strengthPct = Math.round((completedCount / strengthChecks.length) * 100)
  const firstIncomplete = strengthChecks.find((c) => !c.complete)
  // Only ever read while strengthPct < 100 — the section that renders this
  // is hidden entirely once the profile is complete.
  const strengthMessage = `Your profile is ${strengthPct}% complete. ${firstIncomplete?.tip}`

  const weeklyViewCount = views ? views.filter((v) => Date.now() - new Date(v.viewed_at).getTime() < SEVEN_DAYS_MS).length : 0
  const motivatingLine =
    weeklyViewCount > 0
      ? `Your profile was viewed ${weeklyViewCount} time${weeklyViewCount === 1 ? '' : 's'} this week. Keep it updated to stay visible.`
      : (shortlistCount || 0) > 0
        ? `You've been shortlisted ${shortlistCount} time${shortlistCount === 1 ? '' : 's'}. Keep an eye on your messages.`
        : applications.length > 0
          ? `You've sent ${applications.length} application${applications.length === 1 ? '' : 's'}. Stay visible with an updated profile.`
          : 'Complete your profile and start applying to get noticed.'

  return (
    <div className="section">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ fontSize: 28 }}>Your dashboard</h1>
        {/* Equal-width columns: both buttons size to the wider label. */}
        <div style={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: '1fr', gap: 10 }}>
          <Link to="/profile/edit" className="btn btn-primary">
            Edit profile
          </Link>
          <Link to={`/profile/${profile.username || profile.id}`} className="btn btn-ghost">
            View my public profile
          </Link>
        </div>
      </div>

      {!profile.is_live && (() => {
        // A candidate who dropped off before ever reaching the video step
        // (onboarding_step < 5 — login never resumes the wizard for them,
        // it always lands on /dashboard) has a different real blocker than
        // one who saved for later at the video step itself: their earlier
        // steps are incomplete, not just their video. Telling the first
        // group to "add your video" is misleading and sends them to a
        // section of a form that will still fail validation on fields from
        // steps they never finished.
        const droppedOffEarly = (profile.onboarding_step || 1) < 5
        const banner = droppedOffEarly
          ? {
              body: "You started setting up your profile but didn't finish. Complete your profile to go live and start getting discovered by employers.",
              cta: 'Complete my profile',
              to: '/onboarding',
            }
          : {
              body: 'Your profile is almost ready. Add your video to go live and start getting discovered by employers.',
              cta: 'Add my video',
              to: '/profile/edit#video-section',
            }
        return (
          <div className="card" style={{ marginTop: 24, padding: '20px 24px', background: '#FFF8E5', border: '1px solid #F5D889' }}>
            <p style={{ fontSize: 14, fontWeight: 700, color: '#8a5a00' }}>
              Your profile is not yet live — employers can't discover you yet
            </p>
            <p style={{ marginTop: 6, fontSize: 14, color: 'var(--color-text-muted)', lineHeight: 1.6 }}>{banner.body}</p>
            <Link to={banner.to} className="btn btn-primary" style={{ marginTop: 14, display: 'inline-block' }}>
              {banner.cta}
            </Link>
          </div>
        )
      })()}

      <div
        className="card"
        style={{
          marginTop: 24,
          padding: '16px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <p style={{ fontSize: 14, fontWeight: 600 }}>{isOpen ? 'Open to opportunities' : 'Hidden from employers'}</p>
          <p style={{ marginTop: 4, fontSize: 13, color: 'var(--color-text-muted)' }}>
            {isOpen
              ? 'Your profile is visible in the talent feed. Employers can discover and reach out to you directly.'
              : "You won't appear in the talent feed but you can still browse and apply to roles. Only the employers you apply to can see your profile."}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleVisibility}
          disabled={togglingVisibility}
          aria-pressed={isOpen}
          aria-label="Toggle open to opportunities"
          style={{
            flexShrink: 0,
            width: 46,
            height: 26,
            borderRadius: 999,
            border: 'none',
            padding: 3,
            cursor: togglingVisibility ? 'default' : 'pointer',
            background: isOpen ? 'var(--color-primary)' : 'var(--color-border)',
            transition: 'background 0.15s ease',
          }}
        >
          <span
            style={{
              display: 'block',
              width: 20,
              height: 20,
              borderRadius: '50%',
              background: '#fff',
              transform: isOpen ? 'translateX(20px)' : 'translateX(0)',
              transition: 'transform 0.15s ease',
            }}
          />
        </button>
      </div>

      <div id="whats-new-section" style={{ marginTop: 28, scrollMarginTop: 20 }}>
        <h3 style={{ fontSize: 18, marginBottom: 14 }}>What's new</h3>
        {(() => {
          const visibleNudges = standingNudges.filter((item) => !dismissedDeadlineIds.includes(item.id))
          return (
            visibleNudges.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 8 }}>
                {visibleNudges.map((item) => {
                  const isDeadlineNudge = item.id.startsWith('deadline-')
                  return (
                    <div
                      key={item.id}
                      onClick={() => navigate(item.link)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '14px 18px',
                        cursor: 'pointer',
                        fontSize: 14,
                        fontWeight: 600,
                        color: '#8a6100',
                        background: '#fff6e0',
                        borderRadius: 8,
                      }}
                    >
                      <span>{item.text}</span>
                      {isDeadlineNudge && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            dismissDeadlineNudge(item.id)
                          }}
                          aria-label="Dismiss"
                          style={{
                            background: 'none',
                            border: 'none',
                            fontSize: 18,
                            cursor: 'pointer',
                            color: '#8a6100',
                            lineHeight: 1,
                            flexShrink: 0,
                            padding: 0,
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          )
        })()}
        {feedItems.length === 0 ? (
          <p className="card" style={{ padding: 16, fontSize: 14, color: 'var(--color-text-muted)' }}>
            You're all caught up — nothing new since your last visit{views && views.length === 0 ? ', including no profile views yet' : ''}. Keep your
            profile updated and complete to attract more employer attention.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {feedItems.map((item) =>
              item.openInNewTab ? (
                <a
                  key={item.id}
                  href={item.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="card"
                  style={{
                    display: 'block',
                    padding: '14px 18px',
                    cursor: 'pointer',
                    fontSize: 14,
                    fontWeight: 600,
                    color: '#005ef5',
                    textDecoration: 'none',
                  }}
                >
                  {item.text}
                </a>
              ) : (
                <div
                  key={item.id}
                  className="card"
                  onClick={() => navigate(item.link)}
                  style={{ padding: '14px 18px', cursor: 'pointer', fontSize: 14, fontWeight: 600, color: '#005ef5' }}
                >
                  {item.text}
                </div>
              ),
            )}
          </div>
        )}
      </div>

      <div style={{ marginTop: 32 }}>
        <h3 style={{ fontSize: 18, marginBottom: 4 }}>Job search progress</h3>
        <p style={{ fontSize: 14, color: 'var(--color-text-muted)', marginBottom: 14 }}>{motivatingLine}</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
          <Link to="/applications" className="card stat-card-link" style={{ padding: 20 }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Applications sent</p>
            <p style={{ fontSize: 28, fontWeight: 700, marginTop: 6, color: applications.length > 0 ? '#005ef5' : undefined }}>
              {applications.length}
            </p>
          </Link>
          <Link to="/profile-views" className="card stat-card-link" style={{ padding: 20 }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Profile views this week</p>
            <p style={{ fontSize: 28, fontWeight: 700, marginTop: 6, color: weeklyViewCount > 0 ? '#005ef5' : undefined }}>
              {weeklyViewCount}
            </p>
          </Link>
          <Link to="/shortlisted" className="card stat-card-link" style={{ padding: 20 }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Times shortlisted</p>
            <p style={{ fontSize: 28, fontWeight: 700, marginTop: 6, color: (shortlistCount ?? 0) > 0 ? '#005ef5' : undefined }}>
              {shortlistCount ?? 0}
            </p>
          </Link>
          <Link to="/messages" className="card stat-card-link" style={{ padding: 20 }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Messages received</p>
            <p style={{ fontSize: 28, fontWeight: 700, marginTop: 6, color: messagesReceivedCount > 0 ? '#005ef5' : undefined }}>
              {messagesReceivedCount}
            </p>
          </Link>
        </div>
      </div>

      <Link to="/roles" className="dashboard-hero-cta" style={{ marginTop: 32 }}>
        <div>
          <h3>Browse Roles</h3>
          <p>See open roles matched to your skills and apply with one tap.</p>
        </div>
      </Link>
      <Link
        to="/roles?tab=saved"
        style={{ display: 'inline-block', marginTop: 10, fontSize: 13, color: 'var(--color-primary)', fontWeight: 600 }}
      >
        View saved roles
      </Link>

      {strengthPct < 100 && !strengthDismissed && (
        <div className="card" style={{ marginTop: 32, padding: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <h3 style={{ fontSize: 18 }}>Profile strength</h3>
            <button
              type="button"
              onClick={dismissStrength}
              aria-label="Dismiss profile strength"
              style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--color-text-muted)', lineHeight: 1, flexShrink: 0 }}
            >
              ×
            </button>
          </div>
          <div style={{ marginTop: 14, height: 8, borderRadius: 4, background: 'var(--color-bg-soft)' }}>
            <div
              style={{
                width: `${strengthPct}%`,
                height: '100%',
                borderRadius: 4,
                background: 'var(--color-primary)',
                transition: 'width 0.2s ease',
              }}
            />
          </div>
          <p style={{ marginTop: 10, fontSize: 14, color: 'var(--color-text-muted)' }}>{strengthMessage}</p>
          <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {strengthChecks
              .filter((check) => !(check.hideWhenComplete && check.complete))
              .map((check) => (
              <div key={check.key} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: '50%',
                    flexShrink: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11,
                    fontWeight: 700,
                    background: check.complete ? '#e3f9e9' : 'var(--color-bg-soft)',
                    color: check.complete ? '#0f7a3d' : 'var(--color-text-muted)',
                  }}
                >
                  {check.complete ? '✓' : ''}
                </span>
                {check.complete ? (
                  <span style={{ color: 'var(--color-text-muted)' }}>{check.label}</span>
                ) : (
                  <Link to={`/profile/edit${check.anchor}`} style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>
                    {check.label} →
                  </Link>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {workVideoCount === 0 && !workVideoNudgeDismissed && (
        <div
          style={{
            marginTop: 24,
            padding: '24px 28px',
            background: '#EEF4FF',
            borderRadius: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <h3 style={{ fontSize: 18 }}>Stand out from the crowd</h3>
            <button
              type="button"
              onClick={dismissWorkVideoNudge}
              aria-label="Dismiss stand out from the crowd"
              style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--color-text-muted)', lineHeight: 1, flexShrink: 0 }}
            >
              ×
            </button>
          </div>
          <p style={{ marginTop: 10, fontSize: 14, lineHeight: 1.7, color: 'var(--color-text-muted)' }}>
            Talent with work videos gets significantly more employer attention. Show employers how you think and
            what you are capable of. A designer can walk through a project. A developer can screen record a problem
            they solved. A marketer can break down a campaign.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setShowAddVideo(true)} style={{ marginTop: 16 }}>
            Add your first work video
          </button>
        </div>
      )}

      {showAddVideo && (
        <AddWorkVideoModal
          candidateId={profile.id}
          userId={user.id}
          onClose={() => setShowAddVideo(false)}
          onAdded={() => setWorkVideoCount((prev) => (prev || 0) + 1)}
        />
      )}

      {applications.length > 0 && (
        <div style={{ marginTop: 32 }}>
          <h3 style={{ fontSize: 18, marginBottom: 14 }}>Recent applications</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {applications
              .filter((a) => a.roles?.slug)
              .slice(0, 3)
              .map((a) => {
                const employer = a.roles?.employer_profiles
                const avatar = <CompanyAvatar logoUrl={employer?.logo_url} companyName={employer?.company_name} size={36} />
                return (
                  <div
                    key={a.id}
                    className="card stat-card-link"
                    onClick={() => navigate('/applications')}
                    style={{ padding: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, cursor: 'pointer' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                      {employer?.company_slug ? (
                        <Link
                          to={`/company/${employer.company_slug}`}
                          style={{ flexShrink: 0, lineHeight: 0 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {avatar}
                        </Link>
                      ) : (
                        avatar
                      )}
                      <div>
                        <p style={{ fontWeight: 600, fontSize: 14 }}>{a.roles?.title}</p>
                        <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
                          {employer?.company_slug ? (
                            <Link
                              to={`/company/${employer.company_slug}`}
                              style={{ color: 'inherit', textDecoration: 'none' }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {employer.company_name}
                            </Link>
                          ) : (
                            employer?.company_name
                          )}
                        </p>
                      </div>
                    </div>
                    <span className="tag">{getCandidateStatusLabel(a.status)}</span>
                  </div>
                )
              })}
          </div>
          <Link
            to="/applications"
            style={{ display: 'inline-block', marginTop: 12, fontSize: 13, color: 'var(--color-primary)', fontWeight: 600 }}
          >
            View all applications
          </Link>
        </div>
      )}
    </div>
  )
}
