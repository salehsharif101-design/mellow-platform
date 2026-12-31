import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { resolveEmployerId, getEmployerMessageUserIds } from '../../lib/employerAccess.js'
import { notify } from '../../lib/notify.js'
import { callRecommendations } from '../../lib/recommendations.js'
import { getCachedPage, setCachedPage, KEEP_ROLE_LIST, cacheStamp, discardCachedPages, updateCachedPage } from '../../lib/dashboardCache.js'
import { calculateMatchScore } from '../../lib/matchScore.js'
import EmptyState from '../../components/EmptyState.jsx'
import VideoPlayCard from '../../components/VideoPlayCard.jsx'
import WorkVideoButton from '../../components/WorkVideoButton.jsx'
import { pauseOtherVideos } from '../../lib/videoPlayback.js'
import CandidateAvatar from '../../components/CandidateAvatar.jsx'
import ListPageSkeleton from '../../components/ListPageSkeleton.jsx'
import QuickMessageModal from '../../components/QuickMessageModal.jsx'
import ViewToggle from '../../components/ViewToggle.jsx'
import FilterPopover from '../../components/FilterPopover.jsx'
import SkillTags from '../../components/SkillTags.jsx'

const AVAILABILITY_OPTIONS = ['Immediately', 'Within a month', '1 to 3 months', 'Just exploring']
const WORK_STYLE_OPTIONS = ['Remote', 'Hybrid', 'On-site']
const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'shortlisted', label: 'Shortlisted' },
  { value: 'messaged', label: 'Messaged' },
  { value: 'rejected', label: 'Rejected' },
]
const VIEW_MODE_KEY = 'mellow_talent_view_mode'
const SWIPE_THRESHOLD = 80
// The strip along the bottom of the quick screen video that holds its
// progress bar and buttons. A drag starting there isn't a swipe.
const VIDEO_CONTROLS_HEIGHT = 72
const SKILLS_SHOWN_COLLAPSED = 10
const SKIPPED_KEY_PREFIX = 'mellow_talent_skipped_'
// Cards (and so their photos and videos) are rendered this many at a time,
// the next batch as the end of the feed approaches. Every candidate is still
// fetched at once: ranking, search and filters work on the whole list.
const PAGE_SIZE = 20
const LOAD_AHEAD_MARGIN = '600px'

// Quick Screen's "skip" is a per-employer, per-browser preference (not
// synced anywhere server-side) — just enough so a skipped candidate
// doesn't resurface at the very top of the queue the next time this
// employer reopens Quick Screen on this device.
function loadSkipped(employerId) {
  if (!employerId || typeof window === 'undefined') return new Set()
  try {
    return new Set(JSON.parse(localStorage.getItem(SKIPPED_KEY_PREFIX + employerId) || '[]'))
  } catch {
    return new Set()
  }
}

function persistSkipped(employerId, set) {
  if (!employerId || typeof window === 'undefined') return
  try {
    localStorage.setItem(SKIPPED_KEY_PREFIX + employerId, JSON.stringify(Array.from(set)))
  } catch {
    // Best-effort — a private-browsing quota error shouldn't break screening.
  }
}

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function MessageIconSvg() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  )
}

function XIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

// Cards show at most first + last name (e.g. "Amer Zamir Khan Raja Khan" ->
// "Amer Khan"), cleanly, with no ellipsis. The profile page keeps the full
// name, and search still matches against it.
function cardName(fullName) {
  const words = String(fullName || '').trim().split(/\s+/).filter(Boolean)
  if (words.length <= 2) return words.join(' ')
  return `${words[0]} ${words[words.length - 1]}`
}

function RadioOption({ label, checked, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 4px', fontSize: 14, cursor: 'pointer' }}>
      <input type="radio" name="match-role" checked={checked} onChange={onChange} />
      {label}
    </label>
  )
}

function CheckOption({ label, checked, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 4px', fontSize: 14, cursor: 'pointer', whiteSpace: 'nowrap' }}>
      <input type="checkbox" checked={checked} onChange={onChange} />
      {label}
    </label>
  )
}

// The candidate's one-sentence headline, as muted text clamped to `lines`
// with an ellipsis. Renders nothing when they haven't written one.
function Headline({ text, lines, fontSize, style }) {
  const value = (text || '').trim()
  if (!value) return null
  return (
    <p
      style={{
        fontSize,
        lineHeight: 1.4,
        color: 'var(--color-text-muted)',
        display: '-webkit-box',
        WebkitBoxOrient: 'vertical',
        WebkitLineClamp: lines,
        overflow: 'hidden',
        ...style,
      }}
    >
      {value}
    </p>
  )
}

export default function TalentFeed() {
  const { user } = useAuth()

  // "Mellow picks": the dashboard card opens this page with a role id, and
  // it's then only the quick screen, over that role's picks.
  const [searchParams] = useSearchParams()
  const recommendedRoleId = searchParams.get('recommended')
  const navigate = useNavigate()

  const cacheKey = user ? `talent:${user.id}` : null
  // The picks are read against a fresh list, so it can't change mid-review.
  const cached = cacheKey && !recommendedRoleId ? getCachedPage(cacheKey) : null

  const [employerId, setEmployerId] = useState(cached?.employerId ?? null)
  const [candidates, setCandidates] = useState(cached?.candidates ?? [])
  const [shortlistedIds, setShortlistedIds] = useState(new Set(cached?.shortlistedIds ?? []))
  const [workVideos, setWorkVideos] = useState(cached?.workVideos ?? {})
  // For the status filter.
  const [rejectedIds, setRejectedIds] = useState(new Set(cached?.rejectedIds ?? []))
  const [messagedUserIds, setMessagedUserIds] = useState(new Set(cached?.messagedUserIds ?? []))
  // Candidates with a shortlist entry who were rejected, so their card shows
  // no shortlisted tick.
  const [untickedIds, setUntickedIds] = useState(new Set(cached?.untickedIds ?? []))
  const [statusFilter, setStatusFilter] = useState('all')
  const [myRoles, setMyRoles] = useState(cached?.myRoles ?? [])
  // Only a genuinely cold load (nothing cached yet from an earlier visit
  // this session) shows the skeleton — a return visit renders the cached
  // data immediately while load() quietly refreshes it in the background.
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [savingId, setSavingId] = useState(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [activeSkills, setActiveSkills] = useState(new Set())
  const [showAllSkills, setShowAllSkills] = useState(false)
  const [activeAvailability, setActiveAvailability] = useState(new Set())
  const [activeWorkStyle, setActiveWorkStyle] = useState(new Set())

  const [viewMode, setViewMode] = useState(() => {
    if (typeof window === 'undefined') return 'grid'
    return localStorage.getItem(VIEW_MODE_KEY) === 'list' ? 'list' : 'grid'
  })
  const [selectedRoleId, setSelectedRoleId] = useState('')
  const [messagingCandidate, setMessagingCandidate] = useState(null)

  // Coming back with the browser's back button shows as many cards as before,
  // so the scroll position can be restored. Any other visit starts at one page.
  const navigationType = useNavigationType()
  const shownKey = user ? `talent-shown:${user.id}` : null
  const [visibleCount, setVisibleCount] = useState(() => (navigationType === 'POP' && shownKey && getCachedPage(shownKey)) || PAGE_SIZE)
  // The empty marker under the last card; null once everything is showing.
  const [feedEnd, setFeedEnd] = useState(null)

  const [swipeMode, setSwipeMode] = useState(false)
  const [swipeIndex, setSwipeIndex] = useState(0)
  const [swipeSkippedIds, setSwipeSkippedIds] = useState(() => new Set())
  const [skippedIds, setSkippedIds] = useState(() => new Set())
  const touchStartXRef = useRef(null)
  // Quick screen: while a work video pop-up is open, nothing behind it acts.
  const [workVideoOpen, setWorkVideoOpen] = useState(false)
  const swipeVideoRef = useRef(null)
  const resumeSwipeVideoRef = useRef(false)
  // Quick screen intro videos start muted. Once the employer turns sound on or
  // off, that carries over to the next candidates until they leave this page.
  const swipeSoundOnRef = useRef(false)
  // The muted setting this page last applied, to tell it from the employer's.
  const swipeMutedRef = useRef(true)
  const releaseFocusTimerRef = useRef(null)

  // The candidate ids still to decide on, in order; null until fetched.
  const [picks, setPicks] = useState(null)
  const [picksError, setPicksError] = useState('')
  // Decisions still being saved, so leaving waits for them and the dashboard
  // card shows the right count.
  const pendingDecisionsRef = useRef([])
  const swipeOpen = swipeMode || Boolean(recommendedRoleId)

  useEffect(() => {
    if (!user || !recommendedRoleId) return
    callRecommendations('cards')
      .then((data) => setPicks(data.cards.find((c) => c.roleId === recommendedRoleId)?.waiting ?? []))
      .catch(() => setPicksError('Could not load your recommendations — please try again.'))
  }, [user, recommendedRoleId])

  useEffect(() => {
    if (employerId) setSkippedIds(loadSkipped(employerId))
  }, [employerId])

  useEffect(() => {
    localStorage.setItem(VIEW_MODE_KEY, viewMode)
  }, [viewMode])

  useEffect(() => {
    if (shownKey) setCachedPage(shownKey, visibleCount)
  }, [shownKey, visibleCount])

  // Re-created after each batch, so it fires again if the marker is still
  // within reach (a tall screen, or a very fast scroll).
  useEffect(() => {
    if (!feedEnd) return undefined
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleCount(Number.MAX_SAFE_INTEGER)
      return undefined
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        setVisibleCount((count) => count + PAGE_SIZE)
      },
      { rootMargin: LOAD_AHEAD_MARGIN },
    )
    observer.observe(feedEnd)
    return () => observer.disconnect()
  }, [feedEnd, visibleCount])

  useEffect(() => {
    if (!user) return

    async function load() {
      const stamp = cacheStamp()
      const { employerId: resolvedId } = await resolveEmployerId(user.id)
      if (!resolvedId) {
        setError('Finish setting up your company profile before browsing talent.')
        setLoading(false)
        return
      }
      setEmployerId(resolvedId)

      const [
        { data: liveCandidates, error: candidatesError },
        { data: shortlists, error: shortlistError },
        { data: rolesData },
        { data: rejectedApps, error: rejectedError },
        { data: sentMessages, error: messagesError },
        { data: videoRows },
      ] = await Promise.all([
          supabase
            .from('candidate_profiles')
            .select(
              'id, user_id, username, full_name, headline, job_title, current_company, years_of_experience, location, skills, availability, work_style, intro_video_url, avatar_url',
            )
            .eq('is_live', true)
            .eq('is_open_to_opportunities', true)
            // Candidates without an intro video aren't shown in the feed at
            // all — filtered here rather than client-side so they're never
            // fetched. They appear on the next load once they upload one.
            .not('intro_video_url', 'is', null)
            .neq('intro_video_url', '')
            // Belt-and-suspenders alongside is_live: a hired candidate is
            // set availability: 'Not available' (api/meeting-outcome.js)
            // and shouldn't resurface here even in the window before that
            // is_live flip is guaranteed correct everywhere it's set. A
            // plain .neq() would also silently exclude every candidate who
            // has never set an availability at all (SQL's <> is NULL, not
            // true, against a NULL column) — the .is.null half of this
            // keeps those included.
            .or('availability.neq.Not available,availability.is.null')
            .order('created_at', { ascending: false }),
          supabase.from('shortlists').select('candidate_id, status, created_at').eq('employer_id', resolvedId),
          supabase
            .from('roles')
            .select('id, title, required_skills, role_type, work_style')
            .eq('employer_id', resolvedId)
            .eq('is_active', true)
            .order('created_at', { ascending: false }),
          supabase
            .from('applications')
            .select('candidate_id, status_changed_at, applied_at, roles!inner(employer_id)')
            .eq('roles.employer_id', resolvedId)
            .eq('status', 'rejected'),
          // Anything sent by anyone on the company's shared inbox.
          getEmployerMessageUserIds(resolvedId).then((ids) =>
            supabase.from('messages').select('recipient_id').in('sender_id', ids),
          ),
          // Work videos, matched to the feed through the candidate join so
          // they don't have to wait for the candidate list. A row for someone
          // the feed doesn't show is simply never looked up.
          supabase
            .from('candidate_videos')
            .select('id, candidate_id, label, video_url, description, created_at, candidate_profiles!inner(is_live)')
            .eq('candidate_profiles.is_live', true)
            .eq('candidate_profiles.is_open_to_opportunities', true)
            .not('candidate_profiles.intro_video_url', 'is', null),
        ])

      if (candidatesError) {
        setError(candidatesError.message)
        setLoading(false)
        return
      }
      setCandidates(liveCandidates)

      // On error, fall back to whatever was cached rather than an empty
      // array — otherwise the live state stays correct (untouched below)
      // while the cache gets overwritten with a wrong "nothing shortlisted"
      // snapshot that the next visit would render from.
      const shortlistIds = shortlistError ? cached?.shortlistedIds ?? [] : shortlists.map((s) => s.candidate_id)
      if (!shortlistError) setShortlistedIds(new Set(shortlistIds))

      // Rejected either on a role application or from Shortlist Review.
      const rejected =
        shortlistError || rejectedError
          ? cached?.rejectedIds ?? []
          : [...rejectedApps, ...shortlists.filter((s) => s.status === 'rejected')].map((r) => r.candidate_id)
      if (!shortlistError && !rejectedError) setRejectedIds(new Set(rejected))

      const messaged = messagesError ? cached?.messagedUserIds ?? [] : sentMessages.map((m) => m.recipient_id)
      if (!messagesError) setMessagedUserIds(new Set(messaged))

      // The tick needs a shortlist entry that isn't rejected itself and was
      // added after any rejected application, so shortlisting someone again
      // after rejecting them still ticks.
      let unticked = cached?.untickedIds ?? []
      if (!shortlistError && !rejectedError) {
        const lastRejectedAt = new Map()
        rejectedApps.forEach((a) => {
          const at = Date.parse(a.status_changed_at || a.applied_at)
          if (!(lastRejectedAt.get(a.candidate_id) >= at)) lastRejectedAt.set(a.candidate_id, at)
        })
        const tickedIds = new Set(
          shortlists
            .filter((s) => s.status !== 'rejected' && !(Date.parse(s.created_at) <= lastRejectedAt.get(s.candidate_id)))
            .map((s) => s.candidate_id),
        )
        unticked = shortlistIds.filter((id) => !tickedIds.has(id))
        setUntickedIds(new Set(unticked))
      }

      const roles = rolesData || []
      setMyRoles(roles)

      const videosByCandidate = {}
      ;(videoRows || []).forEach((v) => {
        if (!videosByCandidate[v.candidate_id]) videosByCandidate[v.candidate_id] = []
        videosByCandidate[v.candidate_id].push(v)
      })
      setWorkVideos(videosByCandidate)

      setLoading(false)

      if (cacheKey) {
        setCachedPage(cacheKey, {
          employerId: resolvedId,
          candidates: liveCandidates,
          shortlistedIds: shortlistIds,
          rejectedIds: rejected,
          messagedUserIds: messaged,
          untickedIds: unticked,
          workVideos: videosByCandidate,
          myRoles: roles,
        }, stamp)
      }
    }

    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  // Only roles with required_skills set can produce a meaningful score — the
  // skills overlap is the highest-weighted signal, so without it the other
  // three factors alone would be misleadingly precise.
  const scorableRoles = useMemo(() => myRoles.filter((r) => r.required_skills?.length > 0), [myRoles])

  // Defaults to the first scorable role once roles load, so the score shows
  // up without the employer needing to touch the dropdown first.
  useEffect(() => {
    if (selectedRoleId || scorableRoles.length === 0) return
    setSelectedRoleId(scorableRoles[0].id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scorableRoles])

  // Recommended candidates are scored against the role they were picked for.
  const selectedRole = scorableRoles.find((r) => r.id === (recommendedRoleId || selectedRoleId)) || null

  function matchScoreFor(candidate) {
    if (!selectedRole) return null
    return calculateMatchScore(candidate, selectedRole)
  }

  // Ranked by how many candidates have each skill, most common first —
  // the filter bar only shows the top SKILLS_SHOWN_COLLAPSED by default
  // (see showAllSkills) so a platform with a long tail of one-off skills
  // doesn't turn this into a wall of tags.
  const allSkills = useMemo(() => {
    const counts = new Map()
    candidates.forEach((c) => c.skills.forEach((s) => counts.set(s, (counts.get(s) || 0) + 1)))
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([skill]) => skill)
  }, [candidates])
  const visibleSkills = showAllSkills ? allSkills : allSkills.slice(0, SKILLS_SHOWN_COLLAPSED)

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    // The username is the Latin spelling of a name written in another script,
    // so it's searched too, with its hyphens (and any typed) read as spaces.
    const usernameQuery = q.replace(/-/g, ' ').trim()
    const matches = candidates.filter((c) => {
      const matchesSearch =
        !q ||
        [c.full_name, c.job_title, c.location, ...(c.skills || [])]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(q) ||
        (usernameQuery !== '' && (c.username || '').toLowerCase().replace(/-/g, ' ').includes(usernameQuery))
      const matchesSkills = activeSkills.size === 0 || c.skills.some((s) => activeSkills.has(s))
      const matchesAvailability = activeAvailability.size === 0 || activeAvailability.has(c.availability)
      const matchesWorkStyle = activeWorkStyle.size === 0 || (c.work_style || []).some((w) => activeWorkStyle.has(w))
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'shortlisted' && shortlistedIds.has(c.id) && !rejectedIds.has(c.id)) ||
        (statusFilter === 'messaged' && messagedUserIds.has(c.user_id)) ||
        (statusFilter === 'rejected' && rejectedIds.has(c.id))
      return matchesSearch && matchesSkills && matchesAvailability && matchesWorkStyle && matchesStatus
    })

    if (!selectedRole) return matches

    // Highest match score first, across every view (grid/list/quick screen
    // all read this same `filtered` array) — candidates with no score
    // (shouldn't happen once a scorable role is selected, but guarded
    // anyway) sink to the end and otherwise keep their original relative
    // order, via a stable decorate-sort-undecorate so ties don't reshuffle.
    return matches
      .map((c, index) => ({ c, index, score: calculateMatchScore(c, selectedRole) }))
      .sort((a, b) => {
        if (a.score === null) return b.score === null ? a.index - b.index : 1
        if (b.score === null) return -1
        return b.score - a.score || a.index - b.index
      })
      .map((entry) => entry.c)
  }, [
    candidates,
    searchQuery,
    activeSkills,
    activeAvailability,
    activeWorkStyle,
    selectedRole,
    statusFilter,
    shortlistedIds,
    messagedUserIds,
    rejectedIds,
  ])

  function showFirstPage() {
    setVisibleCount(PAGE_SIZE)
  }

  function toggleSkill(skill) {
    showFirstPage()
    setActiveSkills((prev) => {
      const next = new Set(prev)
      if (next.has(skill)) next.delete(skill)
      else next.add(skill)
      return next
    })
  }

  function toggleAvailability(option) {
    showFirstPage()
    setActiveAvailability((prev) => {
      const next = new Set(prev)
      if (next.has(option)) next.delete(option)
      else next.add(option)
      return next
    })
  }

  function toggleWorkStyle(option) {
    showFirstPage()
    setActiveWorkStyle((prev) => {
      const next = new Set(prev)
      if (next.has(option)) next.delete(option)
      else next.add(option)
      return next
    })
  }

  // `roleId` is set only for Mellow picks, which are made for one role.
  async function shortlist(candidateId, { sendEmail = true, roleId = null } = {}) {
    if (!employerId) return
    setActionError('')
    setSavingId(candidateId)
    const { data, error: insertError } = await supabase
      .from('shortlists')
      .insert({ employer_id: employerId, candidate_id: candidateId, ...(roleId && { role_id: roleId }) })
      .select()
      .single()
    if (!insertError || insertError.code === '23505') {
      // The feed keeps its saved copy, with the new shortlist in it, so coming
      // back to it is still instant.
      discardCachedPages({ keep: [...KEEP_ROLE_LIST, 'talent'] })
      updateCachedPage(cacheKey, (feed) => ({ ...feed, shortlistedIds: [...new Set([...feed.shortlistedIds, candidateId])] }))
    }
    if (!insertError) {
      setShortlistedIds((prev) => new Set(prev).add(candidateId))
      if (sendEmail) notify('shortlist-notification', { shortlistId: data.id })
    } else if (insertError.code === '23505') {
      // Already shortlisted (e.g. a stale cache raced a second tab) — not
      // a real failure, so just reflect reality rather than showing an error.
      setShortlistedIds((prev) => new Set(prev).add(candidateId))
    } else {
      setActionError('Could not shortlist that candidate — please try again.')
    }
    setSavingId(null)
    return !insertError || insertError.code === '23505'
  }

  function recordDecision(candidateId, decision) {
    // If this fails the candidate simply stays on the card for next time.
    return callRecommendations('decide', { roleId: recommendedRoleId, candidateId, decision }).catch(() => {})
  }

  // Swipe screening mode — same filtered queue as the grid/list (so any
  // active search/filter carries over into swipe mode too), minus anyone
  // already skipped in an earlier Quick Screen session on this device.
  const feedQueue = useMemo(() => filtered.filter((c) => !skippedIds.has(c.id)), [filtered, skippedIds])
  // Recommended: just the picks, whatever is searched, filtered or skipped on
  // this device. Anyone no longer open to employers isn't in `candidates`.
  const recommendedQueue = useMemo(() => {
    const byId = new Map(candidates.map((c) => [c.id, c]))
    return (picks || []).map((id) => byId.get(id)).filter((c) => c && !swipeSkippedIds.has(c.id))
  }, [candidates, picks, swipeSkippedIds])
  const swipeQueue = recommendedRoleId ? recommendedQueue : feedQueue
  const swipeCandidate = swipeQueue[swipeIndex]
  const swipeDone = swipeQueue.length > 0 && swipeIndex >= swipeQueue.length
  // Skipped candidates drop out of swipeQueue, so they're added back here to
  // keep "reviewed / total" counting everyone seen in this session.
  const swipeReviewed = Math.min(swipeIndex, swipeQueue.length) + swipeSkippedIds.size
  const swipeTotal = swipeQueue.length + swipeSkippedIds.size

  function openSwipeMode() {
    setSwipeIndex(0)
    setSwipeSkippedIds(new Set())
    setSwipeMode(true)
  }

  function closeSwipeMode() {
    if (recommendedRoleId) {
      Promise.allSettled(pendingDecisionsRef.current).then(() => navigate('/employer/dashboard'))
      return
    }
    setSwipeMode(false)
  }

  // Advances first and saves in the background. Awaiting the save before
  // advancing left the same candidate on screen for the whole round-trip, so
  // a second press in that window acted on them again and both presses then
  // advanced the index, passing over the next person. shortlist() reports its
  // own failures, so nothing is lost by not waiting on it.
  function handleSwipeShortlist() {
    // No shortlisting from the Rejected tab: this is also the path for the
    // arrow/L keys and swiping right, not just the button.
    if (!swipeCandidate || statusFilter === 'rejected') return
    const candidateId = swipeCandidate.id
    setSwipeIndex((i) => i + 1)
    // Shortlisting from the quick screen doesn't email the candidate.
    const saved = shortlistedIds.has(candidateId) ? Promise.resolve(true) : shortlist(candidateId, { sendEmail: false, roleId: recommendedRoleId })
    if (recommendedRoleId) {
      pendingDecisionsRef.current.push(saved.then((ok) => ok && recordDecision(candidateId, 'shortlisted')))
    }
  }

  function handleSwipeSkip() {
    if (!swipeCandidate) return
    // A skipped recommendation only leaves the recommendations; Browse talent
    // still shows them.
    if (recommendedRoleId) {
      pendingDecisionsRef.current.push(recordDecision(swipeCandidate.id, 'skipped'))
    } else {
      setSkippedIds((prev) => {
        const next = new Set(prev).add(swipeCandidate.id)
        persistSkipped(employerId, next)
        return next
      })
    }
    // No setSwipeIndex here: skipping removes the candidate from swipeQueue,
    // so the next one slides into the current index on its own.
    setSwipeSkippedIds((prev) => new Set(prev).add(swipeCandidate.id))
  }

  function setSwipeMuted(video, muted) {
    swipeMutedRef.current = muted
    video.muted = muted
  }

  // A browser can refuse to start a video that has sound. It then plays muted,
  // which the player's sound button shows. The employer's choice is kept.
  function playSwipeVideo(video) {
    video.play().catch((err) => {
      // Moving on before it starts also rejects, and isn't a refusal.
      if (err?.name !== 'NotAllowedError' || video.muted) return
      setSwipeMuted(video, true)
      video.play().catch(() => {})
    })
  }

  function handleSwipeVolumeChange(e) {
    releaseSwipeVideoFocusSoon()
    const { muted } = e.currentTarget
    if (muted === swipeMutedRef.current) return
    swipeMutedRef.current = muted
    swipeSoundOnRef.current = !muted
  }

  // Runs for each candidate as they come up, within the swipe, click or key
  // press that brought them, which is when a browser is likeliest to allow sound.
  useLayoutEffect(() => {
    const video = swipeVideoRef.current
    if (!video) return
    setSwipeMuted(video, !swipeSoundOnRef.current)
    // Muted videos start by themselves (autoPlay).
    if (swipeSoundOnRef.current) playSwipeVideo(video)
  }, [swipeOpen, swipeCandidate?.id])

  // While one of the player's controls has focus, the browser keeps its clicks
  // and key presses from the page, so focus is handed back once a control has
  // done something. The wait lets a drag along a slider finish.
  function releaseSwipeVideoFocusSoon() {
    clearTimeout(releaseFocusTimerRef.current)
    releaseFocusTimerRef.current = setTimeout(() => {
      const video = swipeVideoRef.current
      if (!video || document.activeElement !== video || document.fullscreenElement) return
      // Someone who tabbed onto the player itself keeps their place.
      if (video.matches(':focus-visible')) return
      video.blur()
    }, 250)
  }

  function handleSwipeVideoSeeked(e) {
    // The loop starting again is a seek too, and isn't the employer's doing.
    if (e.currentTarget.currentTime > 0.3) releaseSwipeVideoFocusSoon()
  }

  // Leaving fullscreen: focus was left on the player while it lasted.
  useEffect(() => {
    if (!swipeOpen) return
    document.addEventListener('fullscreenchange', releaseSwipeVideoFocusSoon)
    return () => document.removeEventListener('fullscreenchange', releaseSwipeVideoFocusSoon)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swipeOpen])

  // The intro video stops while a work video is open, and carries on
  // afterwards unless the employer had paused it.
  function handleWorkVideoOpen() {
    const v = swipeVideoRef.current
    // Not started yet counts as playing, as it was about to autoplay. Pausing
    // it then also stops it starting behind the pop-up.
    resumeSwipeVideoRef.current = Boolean(v) && (!v.paused || v.played.length === 0)
    v?.pause()
    setWorkVideoOpen(true)
  }

  function handleWorkVideoClose() {
    setWorkVideoOpen(false)
    if (resumeSwipeVideoRef.current && swipeVideoRef.current) playSwipeVideo(swipeVideoRef.current)
  }

  useEffect(() => {
    if (!swipeOpen || workVideoOpen) return
    function onKeyDown(e) {
      // A fullscreen video hides the card, so keys mustn't act on it.
      if (document.fullscreenElement) return
      if (e.key === 'Escape') {
        closeSwipeMode()
        return
      }
      const key = e.key.toLowerCase()
      if (e.key === 'ArrowRight' || key === 'l') handleSwipeShortlist()
      else if (e.key === 'ArrowLeft' || key === 'j') handleSwipeSkip()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swipeOpen, swipeCandidate, shortlistedIds, workVideoOpen])

  function handleTouchStart(e) {
    const { clientX, clientY } = e.touches[0]
    const video = swipeVideoRef.current
    // The player's controls report touches as the video's own.
    const onControls = e.target === video && clientY > video.getBoundingClientRect().bottom - VIDEO_CONTROLS_HEIGHT
    // Touches in the work video pop-up reach the card too (React passes them up
    // from the pop-up), and dragging a progress bar must not count as a swipe.
    // Nor may anything on a fullscreen video, which hides the card.
    touchStartXRef.current = workVideoOpen || onControls || document.fullscreenElement ? null : clientX
  }

  function handleTouchEnd(e) {
    if (touchStartXRef.current === null) return
    const deltaX = e.changedTouches[0].clientX - touchStartXRef.current
    touchStartXRef.current = null
    if (deltaX > SWIPE_THRESHOLD) handleSwipeShortlist()
    else if (deltaX < -SWIPE_THRESHOLD) handleSwipeSkip()
  }

  // Nothing left to review, or the role is paused or closed. `picks` is read
  // once, so finishing a review still ends on the screen below.
  if (recommendedRoleId && picks?.length === 0) return <Navigate to="/employer/dashboard" replace />

  if (loading || (recommendedRoleId && !picks && !picksError)) return <ListPageSkeleton titleWidth={200} rows={6} cards />

  if (error || picksError) {
    return (
      <div className="section">
        <p className="form-error">{error || picksError}</p>
      </div>
    )
  }

  if (swipeOpen) {
    return (
      // inert: with the pop-up open, Tab, Enter and Space can't reach the
      // buttons behind it.
      <div className="swipe-overlay" inert={workVideoOpen ? '' : undefined}>
        <div className="swipe-topbar">
          <button type="button" className="btn btn-ghost" onClick={closeSwipeMode} style={{ padding: '7px 14px', fontSize: 13 }}>
            Exit
          </button>
          <div className="swipe-progress-track">
            <div
              className="swipe-progress-fill"
              style={{ width: `${swipeTotal > 0 ? Math.min(100, (swipeReviewed / swipeTotal) * 100) : 0}%` }}
            />
          </div>
          <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
            {swipeReviewed} / {swipeTotal}
          </p>
        </div>

        <div className="swipe-stage">
          {swipeDone || !swipeCandidate ? (
            <div style={{ textAlign: 'center', maxWidth: 320 }}>
              {/* maxHeight keeps the stage (overflow: hidden) from clipping the
                  button on short screens, e.g. a phone in landscape. It's inert
                  above ~505px of viewport height, where the image is its full
                  220px width like every other empty state. */}
              <img
                src="/Easy_stuff.png"
                alt=""
                style={{ width: '100%', maxWidth: 220, maxHeight: 'calc(100vh - 290px)', objectFit: 'contain', margin: '0 auto 24px', display: 'block' }}
              />
              <h2 style={{ fontSize: 22 }}>You're all caught up</h2>
              <p style={{ marginTop: 8, fontSize: 14, color: 'var(--color-text-muted)' }}>
                You've screened every candidate matching your current filters.
              </p>
              <button type="button" className="btn btn-primary" onClick={closeSwipeMode} style={{ marginTop: 20 }}>
                {recommendedRoleId ? 'Back to dashboard' : 'Back to feed'}
              </button>
            </div>
          ) : (
            <div className="swipe-card" onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd}>
              <div className="swipe-card-media">
                {swipeCandidate.intro_video_url ? (
                  // One element for every candidate (no key): iPhones allow
                  // sound per element, so a new one would start muted again.
                  <video ref={swipeVideoRef} src={swipeCandidate.intro_video_url} autoPlay muted loop playsInline preload="none" controls controlsList="nodownload" onVolumeChange={handleSwipeVolumeChange} onPause={releaseSwipeVideoFocusSoon} onRateChange={releaseSwipeVideoFocusSoon} onSeeked={handleSwipeVideoSeeked} onPlay={(e) => { pauseOtherVideos(e.currentTarget); releaseSwipeVideoFocusSoon() }} />
                ) : (
                  <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--color-bg-soft)' }}>
                    <CandidateAvatar avatarUrl={swipeCandidate.avatar_url} fullName={swipeCandidate.full_name} size={120} style={{ fontSize: 42 }} />
                  </div>
                )}
              </div>
              <div className="swipe-card-info">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
                  <h2 style={{ fontSize: 19 }}>{swipeCandidate.full_name}</h2>
                  {matchScoreFor(swipeCandidate) !== null && (
                    <span className="tag" style={{ background: 'var(--color-primary)', color: '#fff', fontWeight: 700 }}>
                      {matchScoreFor(swipeCandidate)}% match
                    </span>
                  )}
                </div>
                <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 2 }}>
                  {swipeCandidate.current_company ? `${swipeCandidate.job_title} at ${swipeCandidate.current_company}` : swipeCandidate.job_title}
                </p>
                {swipeCandidate.location && (
                  <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>{swipeCandidate.location}</p>
                )}
                <Headline text={swipeCandidate.headline} lines={3} fontSize={13} style={{ marginTop: 6 }} />
                {(swipeCandidate.skills?.length > 0 || workVideos[swipeCandidate.id]) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 8 }}>
                    {swipeCandidate.skills?.length > 0 && (
                      <SkillTags skills={swipeCandidate.skills} max={3} gap={6} tagStyle={{ fontSize: 12 }} />
                    )}
                    <WorkVideoButton
                      key={swipeCandidate.id}
                      videos={workVideos[swipeCandidate.id]}
                      candidateName={swipeCandidate.full_name}
                      onOpen={handleWorkVideoOpen}
                      onClose={handleWorkVideoClose}
                      closeOnEscape
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {!swipeDone && swipeCandidate && (
          <>
            <div className="swipe-actions">
              <button type="button" className="swipe-action-btn skip" onClick={handleSwipeSkip} aria-label="Skip">
                <XIcon />
              </button>
              {statusFilter !== 'rejected' && (
                <button type="button" className="swipe-action-btn shortlist" onClick={handleSwipeShortlist} aria-label="Shortlist">
                  <CheckIcon />
                </button>
              )}
            </div>
            <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--color-text-muted)', paddingBottom: 16, marginTop: -8 }}>
              {statusFilter === 'rejected' ? '✕ to pass' : '✕ to pass, ✓ to shortlist'}
            </p>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="section">
      <h1 style={{ fontSize: 28 }}>Browse talent</h1>
      {actionError && (
        <p className="form-error" style={{ marginTop: 12 }}>
          {actionError}
        </p>
      )}

      <div className="view-toggle" style={{ marginTop: 20, width: 'fit-content', maxWidth: '100%', flexWrap: 'wrap' }}>
        {STATUS_FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            className={`view-toggle-btn${statusFilter === f.value ? ' active' : ''}`}
            onClick={() => {
              setStatusFilter(f.value)
              showFirstPage()
            }}
            aria-pressed={statusFilter === f.value}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* One compact row: search, filters, match-against, quick screen and
          the view toggle. It wraps onto extra lines only on narrow screens. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 20 }}>
        <input
          className="input"
          style={{ flex: '1 1 200px', width: 'auto', minWidth: 0 }}
          placeholder="Search by name, current role, skills, or location…"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value)
            showFirstPage()
          }}
        />

        {allSkills.length > 0 && (
          <FilterPopover label="Filters" activeCount={activeSkills.size} panelWidth={480}>
            <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 10 }}>Skills</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {visibleSkills.map((skill) => (
                <button
                  key={skill}
                  type="button"
                  onClick={() => toggleSkill(skill)}
                  aria-pressed={activeSkills.has(skill)}
                  className="tag"
                  style={{
                    border: 'none',
                    cursor: 'pointer',
                    background: activeSkills.has(skill) ? 'var(--color-primary)' : 'var(--color-bg-soft)',
                    color: activeSkills.has(skill) ? '#fff' : 'var(--color-primary)',
                  }}
                >
                  {skill}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 16, marginTop: 10 }}>
              {allSkills.length > SKILLS_SHOWN_COLLAPSED && (
                <button
                  type="button"
                  onClick={() => setShowAllSkills((prev) => !prev)}
                  style={{ background: 'none', border: 'none', color: 'var(--color-primary)', fontSize: 13, fontWeight: 600, padding: 0, cursor: 'pointer' }}
                >
                  {showAllSkills ? 'Show less' : `Show more (${allSkills.length - SKILLS_SHOWN_COLLAPSED})`}
                </button>
              )}
              {activeSkills.size > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveSkills(new Set())
                    showFirstPage()
                  }}
                  style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: 13, fontWeight: 600, padding: 0, cursor: 'pointer' }}
                >
                  Clear
                </button>
              )}
            </div>
          </FilterPopover>
        )}

        <FilterPopover label="Availability" activeCount={activeAvailability.size}>
          {AVAILABILITY_OPTIONS.map((option) => (
            <CheckOption key={option} label={option} checked={activeAvailability.has(option)} onChange={() => toggleAvailability(option)} />
          ))}
        </FilterPopover>

        <FilterPopover label="Work style" activeCount={activeWorkStyle.size}>
          {WORK_STYLE_OPTIONS.map((option) => (
            <CheckOption key={option} label={option} checked={activeWorkStyle.has(option)} onChange={() => toggleWorkStyle(option)} />
          ))}
        </FilterPopover>

        {scorableRoles.length > 0 && (
          <FilterPopover label={selectedRole ? `Match: ${selectedRole.title}` : 'Match'} maxLabelWidth={200} panelWidth={260}>
            {({ close }) => (
              <>
                <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6 }}>Match against</p>
                {scorableRoles.map((r) => (
                  <RadioOption
                    key={r.id}
                    label={r.title}
                    checked={r.id === selectedRoleId}
                    onChange={() => {
                      setSelectedRoleId(r.id)
                      showFirstPage()
                      close()
                    }}
                  />
                ))}
              </>
            )}
          </FilterPopover>
        )}

        <button type="button" className="btn btn-primary" onClick={openSwipeMode} disabled={filtered.length === 0} style={{ fontSize: 13, padding: '9px 16px', whiteSpace: 'nowrap' }}>
          Quick screen
        </button>

        <div style={{ marginLeft: 'auto' }}>
          <ViewToggle mode={viewMode} onChange={setViewMode} />
        </div>
      </div>

      {myRoles.length > 0 && scorableRoles.length === 0 && (
        <p
          style={{
            marginTop: 14,
            fontSize: 13,
            color: 'var(--color-text-muted)',
            background: 'var(--color-bg-soft)',
            borderRadius: 8,
            padding: '10px 14px',
          }}
        >
          Add required skills to your active roles to see match scores here.{' '}
          <Link to="/employer/roles" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
            Edit your roles →
          </Link>
        </p>
      )}


      {candidates.length === 0 ? (
        <EmptyState
          heading="No talent yet"
          body="We are growing fast. Check back soon or share Mellow with people you know who are looking for opportunities."
          illustration="/Collaborate2.png"
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          heading="No talent matches"
          body="Try a different search term or clear a filter to see more candidates."
          illustration="/Collaborate2.png"
        />
      ) : viewMode === 'grid' ? (
        <div className="compact-grid" style={{ marginTop: 24 }}>
          {filtered.slice(0, visibleCount).map((c) => {
            const profileUrl = `/profile/${c.username || c.id}`
            const score = matchScoreFor(c)
            const isShortlisted = shortlistedIds.has(c.id)
            const showTick = isShortlisted && !untickedIds.has(c.id)
            return (
              <div key={c.id} className="card compact-card">
                <div className="compact-card-actions">
                  {statusFilter !== 'rejected' && (
                    <button
                      type="button"
                      className={`compact-card-icon-btn${showTick ? ' active' : ''}`}
                      disabled={isShortlisted || savingId === c.id}
                      onClick={() => shortlist(c.id)}
                      aria-label={showTick ? 'Shortlisted' : 'Shortlist'}
                      title={showTick ? 'Shortlisted' : 'Shortlist'}
                    >
                      <CheckIcon />
                    </button>
                  )}
                  <button
                    type="button"
                    className="compact-card-icon-btn"
                    onClick={() => setMessagingCandidate(c)}
                    aria-label={`Message ${c.full_name}`}
                    title="Message"
                  >
                    <MessageIconSvg />
                  </button>
                </div>

                <div className="compact-card-media">
                  {c.intro_video_url ? (
                    <VideoPlayCard
                      url={c.intro_video_url}
                      format="auto"
                      objectFit="contain"
                      style={{ position: 'absolute', inset: 0, maxWidth: 'none', aspectRatio: 'auto', borderRadius: 0, margin: 0 }}
                    />
                  ) : (
                    <Link to={profileUrl} className="compact-card-avatar-fallback">
                      <CandidateAvatar avatarUrl={c.avatar_url} fullName={c.full_name} size={76} style={{ fontSize: 28 }} />
                    </Link>
                  )}
                </div>

                <div className="compact-card-body">
                  {score !== null && <span className="match-score-badge">{score}% match</span>}
                  <Link to={profileUrl} style={{ textDecoration: 'none', display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    <CandidateAvatar avatarUrl={c.avatar_url} fullName={c.full_name} size={30} style={{ fontSize: 13 }} />
                    <h3 style={{ fontSize: 14, lineHeight: 1.3, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cardName(c.full_name)}
                    </h3>
                  </Link>
                  <p
                    style={{
                      fontSize: 12,
                      color: 'var(--color-text-muted)',
                      lineHeight: 1.4,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.current_company ? `${c.job_title} at ${c.current_company}` : c.job_title}
                  </p>

                  {c.location && (
                    <p
                      style={{
                        fontSize: 11,
                        color: 'var(--color-text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {c.location}
                    </p>
                  )}

                  <Headline text={c.headline} lines={2} fontSize={12} />

                  {(c.skills || []).length > 0 && (
                    <SkillTags skills={c.skills} max={2} gap={4} tagStyle={{ fontSize: 11, padding: '2px 8px' }} />
                  )}

                  {(c.availability || workVideos[c.id]) && (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      {c.availability && (
                        <span
                          className="tag"
                          style={{ fontSize: 11, padding: '2px 8px', background: '#e3f9e9', color: '#0f7a3d', width: 'fit-content' }}
                        >
                          {c.availability}
                        </span>
                      )}
                      <WorkVideoButton videos={workVideos[c.id]} candidateName={c.full_name} />
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
            gap: 20,
            marginTop: 24,
          }}
        >
          {filtered.slice(0, visibleCount).map((c) => {
            const score = matchScoreFor(c)
            return (
              <div key={c.id} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, position: 'relative' }}>
                <div style={{ position: 'relative' }}>
                  <Link
                    to={`/profile/${c.username || c.id}`}
                    style={{ position: 'absolute', top: 10, left: 10, zIndex: 1, lineHeight: 0 }}
                  >
                    <CandidateAvatar avatarUrl={c.avatar_url} fullName={c.full_name} />
                  </Link>
                  {c.intro_video_url ? (
                    <VideoPlayCard url={c.intro_video_url} />
                  ) : (
                    <div
                      style={{
                        aspectRatio: '9 / 16',
                        width: '100%',
                        maxWidth: 400,
                        margin: '0 auto',
                        background: 'var(--color-bg-soft)',
                        borderRadius: 10,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--color-text-muted)',
                        fontSize: 13,
                      }}
                    >
                      No video yet
                    </div>
                  )}
                </div>

                <div>
                  <Link to={`/profile/${c.username || c.id}`} style={{ textDecoration: 'none' }}>
                    <h3 style={{ fontSize: 17 }}>{cardName(c.full_name)}</h3>
                  </Link>
                  <p style={{ fontSize: 14, color: 'var(--color-text-muted)', marginTop: 2 }}>
                    {c.current_company ? `${c.job_title} at ${c.current_company}` : c.job_title} · {c.location}
                  </p>
                  {c.years_of_experience && (
                    <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                      {c.years_of_experience} experience
                    </p>
                  )}
                  <Headline text={c.headline} lines={3} fontSize={14} style={{ marginTop: 6 }} />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
                    {score !== null && (
                      <span className="tag" style={{ fontSize: 12, background: 'var(--color-primary)', color: '#fff', fontWeight: 700 }}>
                        {score}% match
                      </span>
                    )}
                    {c.availability && (
                      <span className="tag" style={{ display: 'inline-flex', fontSize: 12, background: 'var(--color-bg-soft)' }}>
                        {c.availability}
                      </span>
                    )}
                    <WorkVideoButton videos={workVideos[c.id]} candidateName={c.full_name} />
                  </div>
                </div>

                {c.skills.length > 0 && <SkillTags skills={c.skills} max={5} gap={6} tagStyle={{ fontSize: 12 }} />}

                <div className="talent-list-card-actions" style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                  {statusFilter !== 'rejected' && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ height: 32, padding: '0 14px', fontSize: 13 }}
                      disabled={shortlistedIds.has(c.id) || savingId === c.id}
                      onClick={() => shortlist(c.id)}
                    >
                      {shortlistedIds.has(c.id) && !untickedIds.has(c.id) ? 'Shortlisted' : savingId === c.id ? 'Saving…' : 'Shortlist'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setMessagingCandidate(c)}
                    aria-label={`Message ${c.full_name}`}
                    title="Message"
                  >
                    <MessageIconSvg />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {visibleCount < filtered.length && <div ref={setFeedEnd} aria-hidden="true" style={{ height: 1 }} />}

      {messagingCandidate && (
        <QuickMessageModal
          recipientUserId={messagingCandidate.user_id}
          recipientLabel={messagingCandidate.full_name}
          onClose={() => setMessagingCandidate(null)}
          onSent={(message) => setMessagedUserIds((prev) => new Set(prev).add(message.recipient_id))}
        />
      )}
    </div>
  )
}
