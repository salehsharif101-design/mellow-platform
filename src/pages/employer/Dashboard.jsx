import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { useNotifications } from '../../context/NotificationContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { formatRelativeTime, daysSince } from '../../lib/roleFormat.js'
import { getCachedDashboard, setCachedDashboard, cacheStamp } from '../../lib/dashboardCache.js'
import { resolveEmployerId, getEmployerMessageUserIds } from '../../lib/employerAccess.js'
import ShareButton from '../../components/ShareButton.jsx'
import DashboardSkeleton from '../../components/DashboardSkeleton.jsx'
import RecommendedCards from '../../components/RecommendedCards.jsx'
import { useRecommendationCards } from '../../lib/recommendations.js'

// Matches NotificationContext's poll interval so the pipeline cards' New
// counts stay current even if the employer leaves this tab open while
// reviewing applicants in another one.
const POLL_MS = 30000
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000

const PROFILE_STRENGTH_CHECKS = [
  { key: 'logo', label: 'Company logo uploaded', anchor: '#logo-section', tip: 'Add a company logo to look more credible to candidates.' },
  { key: 'about', label: 'About your company filled in', anchor: '#about-section', tip: 'Add a short description of your company.' },
  { key: 'culture', label: 'Company culture filled in', anchor: '#culture-section', tip: 'Describe what it is like to work at your company.' },
  { key: 'yearEstablished', label: 'Year established added', anchor: '#year-established-field', tip: 'Add the year your company was established — it builds trust with candidates.' },
  { key: 'highlight', label: 'Company highlight filled in', anchor: '#highlight-section', tip: 'Add a highlight that makes your company stand out.' },
  { key: 'video', label: 'Company intro video uploaded', anchor: '#intro-video-section', tip: 'Add a company video to attract more applicants.' },
  { key: 'linkedin', label: 'LinkedIn link added', anchor: '#linkedin-field', tip: 'Add your LinkedIn company page to build trust.' },
  { key: 'website', label: 'Website added', anchor: '#website-field', tip: 'Add your company website.' },
  { key: 'typicalRoles', label: 'Typical roles filled in', anchor: '#typical-roles-section', tip: 'Add the kinds of roles you typically hire for.' },
]

function groupByOtherParty(messages, myIds) {
  const map = new Map()
  for (const m of messages) {
    const otherId = myIds.has(m.sender_id) ? m.recipient_id : m.sender_id
    if (!map.has(otherId)) map.set(otherId, [])
    map.get(otherId).push(m)
  }
  return map
}

export default function EmployerDashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { newApplications, clearApplicationsBadge } = useNotifications()
  const recommendationCards = useRecommendationCards()
  const clearApplicationsBadgeRef = useRef(clearApplicationsBadge)
  clearApplicationsBadgeRef.current = clearApplicationsBadge

  const cacheKey = user ? `employer:${user.id}` : null
  const cached = cacheKey ? getCachedDashboard(cacheKey) : null

  const [employer, setEmployer] = useState(cached?.employer ?? null)
  const [roles, setRoles] = useState(cached?.roles ?? [])
  const [applications, setApplications] = useState(cached?.applications ?? [])
  const [shortlistCount, setShortlistCount] = useState(cached?.shortlistCount ?? 0)
  const [feedItems, setFeedItems] = useState(cached?.feedItems ?? [])
  const [hasUnansweredMessage, setHasUnansweredMessage] = useState(cached?.hasUnansweredMessage ?? false)
  // Only a genuinely cold load (nothing cached yet from an earlier visit
  // this session) shows the skeleton — a return visit renders the cached
  // data immediately while load() quietly refreshes it in the background.
  const [loading, setLoading] = useState(!cached)
  const [nudgeVersion, setNudgeVersion] = useState(0)
  // localStorage (not sessionStorage) and keyed per-user, so a dismissal is
  // permanent — it survives a sign-out/sign-in on this browser, unlike the
  // sessionStorage-backed nudges above — while still not leaking into a
  // different account that later signs in on the same browser.
  const [strengthDismissed, setStrengthDismissed] = useState(
    () => user?.id && localStorage.getItem(`mellow_strength_dismissed_${user.id}`) === '1',
  )
  // Captured once from the first load of this page visit, before our own
  // clearApplicationsBadge() call overwrites last_viewed_applications_at —
  // every subsequent 30s poll reuses this frozen cutoff instead of
  // re-reading the (by then already-updated) column, which would otherwise
  // collapse the feed's window to almost nothing after the first poll.
  const sinceMsRef = useRef(null)
  // Guards clearApplicationsBadge() to fire exactly once per mount — set at
  // the END of load(), after the feed has actually been fetched and set
  // into state, not tied to sinceMsRef (already non-null by then) or to
  // unmounting (see load()'s own comment on this below).
  const hasClearedBadgeRef = useRef(false)

  // Re-reads in case user.id wasn't available yet at the lazy useState
  // initializer above (e.g. a fast client-side navigation into this page).
  useEffect(() => {
    if (!user?.id) return
    setStrengthDismissed(localStorage.getItem(`mellow_strength_dismissed_${user.id}`) === '1')
  }, [user?.id])

  function dismissStrength() {
    if (!user?.id) return
    localStorage.setItem(`mellow_strength_dismissed_${user.id}`, '1')
    setStrengthDismissed(true)
  }

  useEffect(() => {
    if (!user) return

    async function load() {
      const stamp = cacheStamp()
      // Resolves to the owner's own company, or the company they're an
      // active team member of — either way, everyone on the team sees the
      // same dashboard.
      const { employerId } = await resolveEmployerId(user.id)
      if (!employerId) {
        setLoading(false)
        return
      }

      // Requests start as soon as what they need is known, rather than in
      // fixed steps. (.then() is what sends a query.)
      //
      // The first is this user's own cursor (migration 0076) — kept per-user
      // rather than shared on employer_profiles, so one teammate visiting
      // their dashboard doesn't advance the "since last visit" marker for
      // everyone else on the team.
      const viewRequest = supabase
        .from('employer_dashboard_views')
        .select('last_viewed_applications_at')
        .eq('employer_id', employerId)
        .eq('user_id', user.id)
        .maybeSingle()
        .then((result) => result)
      const empRequest = supabase
        .from('employer_profiles')
        .select(
          'id, user_id, company_name, company_slug, logo_url, intro_video_url, about, culture_description, company_highlight, year_established, typical_roles, linkedin_url, website_url',
        )
        .eq('id', employerId)
        .maybeSingle()
        .then((result) => result)
      const myIdsRequest = getEmployerMessageUserIds(employerId)
      // The message inbox is shared across the whole team — a candidate's
      // conversation with "the company" isn't tied to whichever teammate
      // happens to be logged in.
      const messagesRequest = myIdsRequest.then((ids) =>
        ids.length > 0
          ? supabase
              .from('messages')
              .select('id, sender_id, recipient_id, body, sent_at, read_at')
              .or(ids.map((id) => `sender_id.eq.${id},recipient_id.eq.${id}`).join(','))
              .order('sent_at', { ascending: false })
          : { data: [] },
      )

      const viewResult = await viewRequest

      // "Since last visit," capped to the last 7 days regardless of how
      // long it's actually been. Frozen after the first load — see
      // sinceMsRef above. clearApplicationsBadge() (which overwrites
      // last_viewed_applications_at to now) fires right here, strictly
      // after that column's pre-update value has been read into sinceMs —
      // not from a separate effect keyed on `loading`/`employer`, which
      // raced against this fetch whenever a cached dashboard made `loading`
      // start out already false: the badge's UPDATE could land before this
      // SELECT, so sinceMs came back as "now" and the feed looked empty
      // even with real unseen activity.
      if (sinceMsRef.current === null) {
        const sevenDaysAgoMs = Date.now() - SEVEN_DAYS_MS
        const lastViewedAt = viewResult.data?.last_viewed_applications_at
        const lastViewedMs = lastViewedAt ? new Date(lastViewedAt).getTime() : 0
        sinceMsRef.current = Math.max(sevenDaysAgoMs, lastViewedMs)
        // The nav badge itself is intentionally NOT cleared here — clearing
        // it as part of the very first load would zero it out before the
        // employer ever got a chance to see it, so it could only ever show
        // a count for an application that arrives while they're already on
        // this page. It's cleared instead once the feed below has actually
        // been fetched and set into state — see the end of load().
      }
      const sinceMs = sinceMsRef.current
      const sinceIso = new Date(sinceMs).toISOString()

      // None of these depend on the messages or on each other. Applications are
      // filtered by employer via the embedded roles join rather than a
      // separate "get my role ids first" query.
      const activityRequest = Promise.all([
        supabase
          .from('roles')
          .select('id, title, is_active, status, status_changed_at, status_changed_by, status_changed_by_email, created_at, view_count')
          .eq('employer_id', employerId)
          .order('created_at', { ascending: false }),
        supabase
          .from('applications')
          .select('id, status, role_id, applied_at, viewed_at, candidate_profiles(id, username, full_name, avatar_url, job_title, is_live), roles!inner(employer_id)')
          .eq('roles.employer_id', employerId),
        // Excludes rejected entries — Shortlist Review moves a candidate to
        // status 'rejected' rather than deleting the row (so the history
        // survives), and this count should reflect active shortlists only,
        // matching what the Shortlist page itself now shows.
        supabase.from('shortlists').select('id', { count: 'exact', head: true }).eq('employer_id', employerId).neq('status', 'rejected'),
        supabase.from('company_views').select('viewed_at, viewer_id').eq('employer_id', employerId).gt('viewed_at', sinceIso),
        // Someone else's shortlist/note/status actions were previously
        // invisible to the rest of the team's "what's new" feed — visible
        // in the per-applicant activity timeline, but never surfaced here,
        // despite this being exactly the kind of event a shared team
        // account should want to see. actor_user_id excludes the current
        // viewer's own actions (they already know what they just did).
        supabase
          .from('candidate_activity_log')
          .select('id, candidate_id, role_id, event_type, detail, created_at, actor_user_id, candidate_profiles(username, full_name)')
          .eq('employer_id', employerId)
          .in('event_type', ['shortlisted', 'note_added', 'status_changed'])
          .gt('created_at', sinceIso)
          .order('created_at', { ascending: false }),
        // Needed to turn an activity row's actor_user_id into an actual
        // "by <email>" — or, when the actor is the owner (or unresolvable,
        // e.g. a removed teammate), no attribution at all. See
        // resolveActorLabel below.
        supabase.from('employer_team_members').select('user_id, invited_email').eq('employer_id', employerId).eq('status', 'active'),
        supabase
          .from('video_questions')
          .select('id, role_id, answered_at, candidate_profiles(full_name), roles(title)')
          .eq('employer_id', employerId)
          .eq('status', 'answered')
          .gt('answered_at', sinceIso),
        // expired_at (set by the expiry cron alongside status) rather than
        // asked_at — asked_at is always ~3 days stale by the time a
        // question expires, so filtering on it would either miss every
        // expiry or require a much wider sinceIso just for this one source.
        supabase
          .from('video_questions')
          .select('id, role_id, expired_at, candidate_profiles(full_name), roles(title)')
          .eq('employer_id', employerId)
          .eq('status', 'expired')
          .gt('expired_at', sinceIso),
      ])

      const [empResult, myIdList, allMessagesResult] = await Promise.all([empRequest, myIdsRequest, messagesRequest])

      const emp = empResult.data
      if (!emp) {
        setLoading(false)
        return
      }

      const myIds = new Set(myIdList)
      const allMessages = allMessagesResult.data || []

      const messagesByOther = groupByOtherParty(allMessages, myIds)
      let unanswered = false
      messagesByOther.forEach((msgs) => {
        const latest = msgs[0]
        // Unread, like the Messages page's dot: a thread whose last message
        // was opened (e.g. a candidate's closing thank-you) isn't waiting on
        // anyone, and would otherwise keep this banner up until a reply.
        if (
          !myIds.has(latest.sender_id) &&
          !latest.read_at &&
          Date.now() - new Date(latest.sent_at).getTime() > THREE_DAYS_MS
        ) {
          unanswered = true
        }
      })

      const unreadSince = allMessages.filter(
        (m) => myIds.has(m.recipient_id) && !m.read_at && new Date(m.sent_at).getTime() > sinceMs,
      )
      const unreadBySender = new Map()
      unreadSince.forEach((m) => {
        const entry = unreadBySender.get(m.sender_id) || { count: 0, latest: m.sent_at }
        entry.count += 1
        if (m.sent_at > entry.latest) entry.latest = m.sent_at
        unreadBySender.set(m.sender_id, entry)
      })
      const senderIds = Array.from(unreadBySender.keys())

      const [
        [
          rolesResult,
          applicationsResult,
          shortlistResult,
          companyViewsResult,
          activityResult,
          teamMembersResult,
          answeredQuestionsResult,
          expiredQuestionsResult,
        ],
        senderProfilesResult,
      ] = await Promise.all([
        activityRequest,
        senderIds.length > 0
          ? supabase.from('candidate_profiles').select('user_id, full_name').in('user_id', senderIds)
          : { data: [] },
      ])

      const myRoles = rolesResult.data || []
      const apps = applicationsResult.data || []
      const shortlistTotal = shortlistResult.count || 0
      const views = companyViewsResult.data || []
      const namesBySenderId = Object.fromEntries((senderProfilesResult.data || []).map((p) => [p.user_id, p.full_name]))
      // Only live profiles are readable above. For other senders, fetch just
      // their name (migration 0097).
      const hiddenSenderIds = senderIds.filter((id) => !namesBySenderId[id])
      if (hiddenSenderIds.length > 0) {
        const { data: names } = await supabase.rpc('messaged_candidate_names', { uids: hiddenSenderIds })
        ;(names || []).forEach((n) => {
          namesBySenderId[n.candidate_user_id] = n.full_name
        })
      }
      const teamEmailsByUserId = Object.fromEntries(
        (teamMembersResult.data || []).filter((m) => m.user_id).map((m) => [m.user_id, m.invited_email]),
      )
      // Only ever null for 'status_changed'/'shortlisted' rows — the DB
      // triggers that write those (migration 0057) never record who
      // performed the action, unlike note_added's, which does. Rather than
      // guess, an unknown actor gets no attribution at all — silence is
      // never wrong, "by a teammate" when it was actually the owner (or
      // there's no team) is.
      function resolveActorLabel(actorUserId) {
        if (!actorUserId || actorUserId === emp.user_id) return null
        return teamEmailsByUserId[actorUserId] || null
      }
      const otherActivity = (activityResult.data || []).filter((e) => e.actor_user_id !== user.id)

      const newApps = apps.filter((a) => a.applied_at && new Date(a.applied_at).getTime() > sinceMs)
      const newAppsByRole = new Map()
      newApps.forEach((a) => {
        const entry = newAppsByRole.get(a.role_id) || { count: 0, latest: a.applied_at }
        entry.count += 1
        if (a.applied_at > entry.latest) entry.latest = a.applied_at
        newAppsByRole.set(a.role_id, entry)
      })

      const items = []
      newAppsByRole.forEach((entry, roleId) => {
        const role = myRoles.find((r) => r.id === roleId)
        if (!role) return
        items.push({
          id: `apps-${roleId}`,
          text: `${entry.count} new applicant${entry.count === 1 ? '' : 's'} to ${role.title}`,
          link: `/employer/roles/${roleId}/applicants`,
          timestamp: entry.latest,
        })
      })
      // A teammate pausing or closing a role since last visit — status_changed_by_email
      // is denormalized onto the role row itself (migration 0075, same reason
      // candidate_notes.author_email exists: RLS on public.users only ever lets
      // someone read their own row, so there's no other way to resolve who did
      // this). Excludes the actor's own change via status_changed_by, not a
      // fixed "owner vs teammate" distinction, so this fires for whoever
      // *didn't* make the change, whether that's the owner or another teammate.
      myRoles
        .filter(
          (r) =>
            r.status_changed_at &&
            new Date(r.status_changed_at).getTime() > sinceMs &&
            (r.status === 'paused' || r.status === 'closed') &&
            r.status_changed_by !== user.id,
        )
        .forEach((r) => {
          items.push({
            id: `role-status-${r.id}-${r.status}`,
            text: `${r.status_changed_by_email || 'A team member'} ${r.status} the role ${r.title}`,
            link: '/employer/roles',
            timestamp: r.status_changed_at,
          })
        })

      unreadBySender.forEach((entry, senderId) => {
        const name = namesBySenderId[senderId] || 'Talent'
        items.push({
          id: `msg-${senderId}`,
          text: entry.count === 1 ? `New message from ${name}` : `${entry.count} new messages from ${name}`,
          link: '/employer/messages',
          timestamp: entry.latest,
        })
      })
      // Deduped by viewer — company_views has no per-viewer uniqueness, so
      // one candidate refreshing the company page 3 times would otherwise
      // read as "3 talents viewed your company profile."
      const uniqueViewerIds = new Set(views.map((v) => v.viewer_id).filter(Boolean))
      if (uniqueViewerIds.size > 0) {
        const latestView = views.reduce((max, v) => (v.viewed_at > max ? v.viewed_at : max), views[0].viewed_at)
        items.push({
          id: 'company-views',
          text: `${uniqueViewerIds.size} talent${uniqueViewerIds.size === 1 ? '' : 's'} viewed your company profile`,
          link: emp.company_slug ? `/company/${emp.company_slug}` : '/employer/dashboard',
          timestamp: latestView,
        })
      }

      otherActivity.forEach((e) => {
        const candidateName = e.candidate_profiles?.full_name || 'a candidate'
        const profileLink = `/profile/${e.candidate_profiles?.username || e.candidate_id}`
        const actorLabel = resolveActorLabel(e.actor_user_id)
        let text
        if (e.event_type === 'shortlisted') {
          text = `${candidateName} was shortlisted${actorLabel ? ` by ${actorLabel}` : ''}`
        } else if (e.event_type === 'note_added') {
          text = actorLabel ? `${actorLabel} added a note about ${candidateName}` : `A note was added about ${candidateName}`
        } else {
          text = `${candidateName}'s status was changed to ${e.detail || 'a new stage'}${actorLabel ? ` by ${actorLabel}` : ''}`
        }
        // A note opens on the candidate's card in the pipeline of the role it
        // was written for. Without that card (no role, role deleted, or no
        // longer an applicant to it) it opens the profile, like the rest.
        const hasPipelineCard =
          e.event_type === 'note_added' &&
          myRoles.some((r) => r.id === e.role_id) &&
          apps.some((a) => a.role_id === e.role_id && a.candidate_profiles?.id === e.candidate_id)
        const link = hasPipelineCard ? `/employer/roles/${e.role_id}/applicants?candidate=${e.candidate_id}` : profileLink
        items.push({ id: `activity-${e.id}`, text, link, timestamp: e.created_at })
      })

      ;(answeredQuestionsResult.data || []).forEach((q) => {
        const candidateName = q.candidate_profiles?.full_name || 'A candidate'
        items.push({
          id: `question-answered-${q.id}`,
          text: `${candidateName} answered your video question for ${q.roles?.title || 'a role'}`,
          link: `/employer/roles/${q.role_id}/applicants`,
          timestamp: q.answered_at,
        })
      })

      ;(expiredQuestionsResult.data || []).forEach((q) => {
        const candidateName = q.candidate_profiles?.full_name || 'A candidate'
        items.push({
          id: `question-expired-${q.id}`,
          text: `${candidateName} did not answer your question for ${q.roles?.title || 'a role'} in time`,
          link: `/employer/roles/${q.role_id}/applicants`,
          timestamp: q.expired_at,
        })
      })

      items.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))

      setEmployer(emp)
      setRoles(myRoles)
      setApplications(apps)
      setShortlistCount(shortlistTotal)
      setHasUnansweredMessage(unanswered)
      setFeedItems(items)
      setLoading(false)

      // Only now — after the feed above has actually been fetched and
      // handed to setFeedItems — is this visit truly "seen." Previously
      // this fired on unmount instead, which cleared the badge even if the
      // employer navigated away before load() ever finished, marking a
      // visit as seen that never actually showed them anything.
      if (!hasClearedBadgeRef.current) {
        hasClearedBadgeRef.current = true
        clearApplicationsBadgeRef.current()
      }

      if (cacheKey) {
        setCachedDashboard(cacheKey, {
          employer: emp,
          roles: myRoles,
          applications: apps,
          shortlistCount: shortlistTotal,
          hasUnansweredMessage: unanswered,
          feedItems: items,
        }, stamp)
      }
    }

    load()
    const interval = setInterval(load, POLL_MS)
    return () => clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  const activeNudge = useMemo(() => {
    if (!employer) return null
    const candidates = []
    if (hasUnansweredMessage) {
      candidates.push({
        key: 'unanswered-messages',
        text: 'You have unanswered messages. Candidates are waiting for your response.',
        linkTo: '/employer/messages',
        linkLabel: 'View messages',
      })
    }
    if (!employer.intro_video_url) {
      candidates.push({
        key: 'no-video',
        text: 'Add a company video to get more applicants.',
        linkTo: '/employer/profile/edit',
        linkLabel: 'Edit Profile',
      })
    }
    if (!employer.about || !employer.linkedin_url || !employer.website_url) {
      candidates.push({
        key: 'incomplete-profile',
        text: 'Complete your profile to build trust with candidates.',
        linkTo: '/employer/profile/edit',
        linkLabel: 'Edit Profile',
      })
    }
    return candidates.find((c) => sessionStorage.getItem(`dismissed_nudge_${c.key}`) !== '1') || null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employer, hasUnansweredMessage, nudgeVersion])

  function dismissNudge(key) {
    sessionStorage.setItem(`dismissed_nudge_${key}`, '1')
    setNudgeVersion((v) => v + 1)
  }

  if (loading) return <DashboardSkeleton />

  if (!employer) {
    return (
      <div className="section">
        <p>
          Finish setting up your company profile. <Link to="/employer/onboarding">Continue →</Link>
        </p>
      </div>
    )
  }

  const strengthChecks = PROFILE_STRENGTH_CHECKS.map((check) => {
    let complete = false
    if (check.key === 'logo') complete = Boolean(employer.logo_url)
    else if (check.key === 'about') complete = Boolean(employer.about)
    else if (check.key === 'culture') complete = Boolean(employer.culture_description)
    else if (check.key === 'yearEstablished') complete = Boolean(employer.year_established)
    else if (check.key === 'highlight') complete = Boolean(employer.company_highlight)
    else if (check.key === 'video') complete = Boolean(employer.intro_video_url)
    else if (check.key === 'linkedin') complete = Boolean(employer.linkedin_url)
    else if (check.key === 'website') complete = Boolean(employer.website_url)
    else if (check.key === 'typicalRoles') complete = Boolean(employer.typical_roles)
    return { ...check, complete }
  })
  const strengthCompletedCount = strengthChecks.filter((c) => c.complete).length
  const strengthPct = Math.round((strengthCompletedCount / strengthChecks.length) * 100)
  const firstIncompleteStrengthCheck = strengthChecks.find((c) => !c.complete)
  // Only ever read while strengthPct < 100 — the section that renders this
  // is hidden entirely once the profile is complete.
  const strengthMessage = `Your profile is ${strengthPct}% complete. ${firstIncompleteStrengthCheck?.tip}`

  // Feeds the "Active roles" stat tile specifically — is_active (open
  // only), unrelated to which roles the pipeline below shows.
  const activeRoles = roles.filter((r) => r.is_active)

  // The pipeline itself shows open AND paused roles — a paused role is
  // still something the employer needs to review applicants for, just
  // temporarily not accepting new ones — only closed roles drop out.
  const pipelineRoles = roles.filter((r) => r.status === 'open' || r.status === 'paused')

  // Applications from candidates with a live profile — employers can't read
  // non-live profiles, so those applications never show in the pipeline.
  const liveApplications = applications.filter((a) => a.candidate_profiles && a.candidate_profiles.is_live !== false)

  const pipeline = pipelineRoles.map((role) => {
    // Only applicants with a live candidate profile — employers can't read
    // non-live profiles, so those applications never show in the pipeline.
    const roleApps = applications.filter((a) => a.role_id === role.id && a.candidate_profiles && a.candidate_profiles.is_live !== false)
    const total = roleApps.length
    const unviewed = roleApps.filter((a) => !a.viewed_at).length
    const shortlistedCount = roleApps.filter((a) => a.status === 'shortlisted').length
    const rejectedCount = roleApps.filter((a) => a.status === 'rejected').length
    const views = role.view_count || 0
    const conversion = views > 0 ? Math.round((total / views) * 100) : null
    const daysOpen = daysSince(role.created_at)
    // A role with few views has a distribution problem, not a description
    // problem — telling its owner to rewrite the description is the wrong
    // advice for a role nobody has actually seen yet. Only surface the
    // description tip once there's been a meaningful amount of traffic that
    // still isn't converting.
    const lowViews = daysOpen > 14 && views < 10
    const lowConversion = daysOpen > 14 && views >= 10 && total < 5
    return { role, total, unviewed, shortlistedCount, rejectedCount, views, conversion, daysOpen, lowViews, lowConversion, isPaused: role.status === 'paused' }
  })

  const rejectedApplications = applications.filter((a) => a.status === 'rejected')

  return (
    <div className="section">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ fontSize: 28 }}>{employer.company_name} dashboard</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {/* Equal-width columns: both buttons size to the wider label. */}
          <div style={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: '1fr', gap: 10 }}>
            <Link to="/employer/profile/edit" className="btn btn-primary">
              Edit profile
            </Link>
            {employer.company_slug && (
              <Link to={`/company/${employer.company_slug}`} className="btn btn-ghost">
                View Profile
              </Link>
            )}
          </div>
          {employer.company_slug && (
            <ShareButton url={`${window.location.origin}/company/${employer.company_slug}`} label="Share profile" />
          )}
        </div>
      </div>

      {activeNudge && (
        <div
          className="card"
          style={{
            marginTop: 24,
            padding: '16px 20px',
            background: '#eef4ff',
            border: 'none',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <p style={{ fontSize: 14, fontWeight: 600 }}>{activeNudge.text}</p>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexShrink: 0 }}>
            <Link to={activeNudge.linkTo} className="btn btn-primary" style={{ padding: '8px 16px', fontSize: 13 }}>
              {activeNudge.linkLabel}
            </Link>
            <button
              type="button"
              onClick={() => dismissNudge(activeNudge.key)}
              aria-label="Dismiss"
              style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--color-text-muted)', lineHeight: 1 }}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <div id="whats-new-section" style={{ marginTop: 28, scrollMarginTop: 20 }}>
        <h3 style={{ fontSize: 18, marginBottom: 14 }}>What's new</h3>
        {feedItems.length === 0 ? (
          <p className="card" style={{ padding: 16, fontSize: 14, color: 'var(--color-text-muted)' }}>
            You're all caught up — nothing new since your last visit.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {feedItems.map((item) => (
              <div
                key={item.id}
                className="card"
                onClick={() => navigate(item.link)}
                style={{ padding: '14px 18px', cursor: 'pointer', fontSize: 14, fontWeight: 600, color: '#005ef5' }}
              >
                {item.text}
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 20, marginTop: 28 }}>
        <Link to="/employer/roles" className="card stat-card-link" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16 }}>Active roles</h3>
          <p style={{ fontSize: 32, fontWeight: 700, marginTop: 10, color: activeRoles.length > 0 ? '#005ef5' : undefined }}>
            {activeRoles.length}
          </p>
        </Link>
        <Link to="/employer/applicants" className="card stat-card-link" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
            Applications received
            {newApplications > 0 && (
              <span className="notif-badge" aria-label={`${newApplications} new applications`}>
                {newApplications > 9 ? '9+' : newApplications}
              </span>
            )}
          </h3>
          <p style={{ fontSize: 32, fontWeight: 700, marginTop: 10, color: liveApplications.length > 0 ? '#005ef5' : undefined }}>
            {liveApplications.length}
          </p>
        </Link>
        <Link to="/employer/shortlist" className="card stat-card-link" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16 }}>Shortlisted talent</h3>
          <p style={{ fontSize: 32, fontWeight: 700, marginTop: 10, color: shortlistCount > 0 ? '#005ef5' : undefined }}>
            {shortlistCount}
          </p>
        </Link>
        <Link to="/employer/rejected" className="card stat-card-link" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16 }}>Rejected talent</h3>
          <p style={{ fontSize: 32, fontWeight: 700, marginTop: 10, color: rejectedApplications.length > 0 ? '#005ef5' : undefined }}>
            {rejectedApplications.length}
          </p>
        </Link>
        <Link to="/employer/roles/new" className="card stat-card-link" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16 }}>Post a new role</h3>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 10 }}>
            Create a role and start receiving applications.
          </p>
        </Link>
        <Link to="/employer/team" className="card stat-card-link" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16 }}>Team</h3>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 10 }}>
            Invite teammates to help manage your account.
          </p>
        </Link>
        <RecommendedCards cards={recommendationCards} />
      </div>

      <div style={{ marginTop: 36 }}>
        <h3 style={{ fontSize: 18, marginBottom: 14 }}>Hiring pipeline</h3>
        {pipeline.length === 0 ? (
          <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>
            No active roles yet. <Link to="/employer/roles/new">Post a role</Link> to start building your pipeline.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {pipeline.map(({ role, total, unviewed, shortlistedCount, rejectedCount, views, conversion, daysOpen, lowViews, lowConversion, isPaused }) => (
              <div
                key={role.id}
                className="card"
                onClick={() => navigate(`/employer/roles/${role.id}/applicants`)}
                style={{ padding: 20, cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                  <div>
                    <p style={{ fontWeight: 700, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      {role.title}
                      {isPaused && (
                        <span className="tag" style={{ fontWeight: 700, background: '#fff6e0', color: '#8a6100' }}>
                          Paused
                        </span>
                      )}
                    </p>
                    <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 4 }}>
                      Posted {formatRelativeTime(role.created_at)} · Open {daysOpen} day{daysOpen === 1 ? '' : 's'}
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
                    {unviewed > 0 && (
                      <span className="tag" style={{ fontWeight: 700, background: 'var(--color-primary)', color: '#fff' }}>
                        New: {unviewed}
                      </span>
                    )}
                    <span className="tag">
                      {total} applicant{total === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 10 }}>
                  {views} view{views === 1 ? '' : 's'} · {total} applied · {shortlistedCount} shortlisted · {rejectedCount} rejected
                  {conversion !== null && ` · ${conversion}% view-to-apply`}
                </p>
                {lowViews && (
                  <p style={{ fontSize: 12, color: '#8a6100', background: '#fff6e0', borderRadius: 6, padding: '6px 10px', marginTop: 10, display: 'inline-block' }}>
                    This role isn't getting much visibility — try sharing it directly with candidates
                  </p>
                )}
                {lowConversion && (
                  <p style={{ fontSize: 12, color: '#8a6100', background: '#fff6e0', borderRadius: 6, padding: '6px 10px', marginTop: 10, display: 'inline-block' }}>
                    Consider updating your role description to attract more applicants
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <Link to="/employer/talent" className="dashboard-hero-cta" style={{ marginTop: 36 }}>
        <div>
          <h3>Browse Talent</h3>
          <p>Discover candidates ready to work with you — watch intro videos and shortlist in one tap.</p>
        </div>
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
            {strengthChecks.map((check) => (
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
                  <Link to={`/employer/profile/edit${check.anchor}`} style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>
                    {check.label} →
                  </Link>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
