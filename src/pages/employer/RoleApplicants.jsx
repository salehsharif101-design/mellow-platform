import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { resolveEmployerId } from '../../lib/employerAccess.js'
import { notify } from '../../lib/notify.js'
import { formatRelativeTime } from '../../lib/roleFormat.js'
import CandidateAvatar from '../../components/CandidateAvatar.jsx'
import EmptyState from '../../components/EmptyState.jsx'
import QuickMessageModal from '../../components/QuickMessageModal.jsx'
import CandidateNotesThread from '../../components/CandidateNotesThread.jsx'
import CandidateActivityTimeline from '../../components/CandidateActivityTimeline.jsx'
import RoleAnalyticsPanel from '../../components/RoleAnalyticsPanel.jsx'
import ManageStagesModal from '../../components/ManageStagesModal.jsx'
import AskQuestionModal from '../../components/AskQuestionModal.jsx'
import VideoPlayCard from '../../components/VideoPlayCard.jsx'
import ApplicantVideoPlayer from '../../components/ApplicantVideoPlayer.jsx'
import WorkVideoButton from '../../components/WorkVideoButton.jsx'
import {
  STATUS_LABELS,
  STATUS_COLORS,
  ensureBuiltinStages,
  backfillBuiltinStageIds,
  statusForStage,
  stageBadgeColor,
  reviewingStageId,
  shortlistedStageId,
} from '../../lib/pipelineStages.js'
import { daysLeftToAnswer, isPastDeadline, getAskQuestionAvailability } from '../../lib/videoQuestions.js'
import PageLoading from '../../components/PageLoading.jsx'
import { KEEP_ROLE_LIST, discardCachedPages } from '../../lib/dashboardCache.js'

const QUESTION_STATUS_LABELS = { pending: 'Pending', answered: 'Answered', expired: 'Expired' }
const QUESTION_STATUS_COLORS = {
  pending: { background: '#fff6e0', color: '#8a6100' },
  answered: { background: '#e3f9e9', color: '#0f7a3d' },
  expired: { background: 'var(--color-bg-soft)', color: 'var(--color-text-muted)' },
}

// True only for a genuine employer-added custom stage — never New, Rejected
// (neither is ever a row), or the builtin Reviewing/Shortlisted rows.
function isGenuineCustomStage(stageId, roleId) {
  return Boolean(stageId) && stageId !== reviewingStageId(roleId) && stageId !== shortlistedStageId(roleId)
}

const ADD_CUSTOM_STAGE_VALUE = '__add_custom_stage__'

// Every non-fixed stage — the builtin Reviewing/Shortlisted rows and any
// employer-added custom one — is layered on top of the 'reviewing' status
// rather than replacing it, except the builtin Shortlisted row (see
// statusForStage in lib/pipelineStages.js). This turns a raw <select> value
// ('applied' | 'rejected' | `custom:<stage id>`) into the
// { status, customStageId } pair applications actually stores. 'applied'
// and 'rejected' are the only two values that are never a stage row.
function parseStageValue(value, roleId, stages) {
  if (value.startsWith('custom:')) {
    const id = value.slice(7)
    const stage = stages.find((s) => s.id === id) || { id }
    return { status: statusForStage(stage, roleId), customStageId: id }
  }
  return { status: value, customStageId: null }
}

function stageValueFor(application) {
  return application.custom_stage_id ? `custom:${application.custom_stage_id}` : application.status
}

// Some candidates typed several skills into one entry ("POWER BI, EXCEL,
// PYTHON"). For display and filtering only, each entry is split on commas,
// trimmed and emptied of blanks, and repeats within one candidate are dropped
// ignoring case. Stored profile data is never changed.
function splitSkills(skills) {
  const seen = new Set()
  const out = []
  for (const entry of skills || []) {
    if (typeof entry !== 'string') continue
    for (const piece of entry.split(',')) {
      const skill = piece.trim()
      const key = skill.toLowerCase()
      if (!skill || seen.has(key)) continue
      seen.add(key)
      out.push(skill)
    }
  }
  return out
}

// The skill chips, collapsed to their first row with the talent feed's "Show
// more" / "Show less" link. How many fit on that row depends on the screen,
// so it's measured. Chips below it are made invisible as well as clipped, so
// they can't be tabbed to.
function SkillFilter({ skills, activeSkills, onToggle }) {
  const [showAll, setShowAll] = useState(false)
  // Index of the first chip past the first row (skills.length if all fit),
  // and the height of that first row.
  const [firstRow, setFirstRow] = useState({ count: skills.length, height: null })
  const rowRef = useRef(null)

  useLayoutEffect(() => {
    const row = rowRef.current
    let cancelled = false
    function measure() {
      if (cancelled) return
      const chips = [...row.querySelectorAll('button')]
      if (chips.length === 0) return
      const next = chips.findIndex((chip) => chip.offsetTop > chips[0].offsetTop)
      const count = next === -1 ? chips.length : next
      const height = chips[0].offsetTop + chips[0].offsetHeight
      setFirstRow((prev) => (prev.count === count && prev.height === height ? prev : { count, height }))
    }
    measure()
    // Chip widths change once the web font arrives, and rows with the screen.
    document.fonts?.ready.then(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [skills])

  const hidden = skills.slice(firstRow.count)
  const hiddenSelected = hidden.filter((skill) => activeSkills.has(skill)).length
  const collapsed = !showAll && hidden.length > 0

  return (
    <div style={{ marginTop: 24 }}>
      <div
        ref={rowRef}
        style={{
          display: 'flex',
          gap: 8,
          flexWrap: 'wrap',
          alignItems: 'center',
          position: 'relative',
          overflow: 'hidden',
          maxHeight: collapsed ? firstRow.height : 'none',
        }}
      >
        <span style={{ fontSize: 13, color: 'var(--color-text-muted)', fontWeight: 600 }}>Filter by skill:</span>
        {skills.map((skill, index) => (
          <button
            key={skill}
            type="button"
            onClick={() => onToggle(skill)}
            aria-pressed={activeSkills.has(skill)}
            className="tag"
            style={{
              border: 'none',
              cursor: 'pointer',
              background: activeSkills.has(skill) ? 'var(--color-primary)' : 'var(--color-bg-soft)',
              color: activeSkills.has(skill) ? '#fff' : 'var(--color-primary)',
              visibility: collapsed && index >= firstRow.count ? 'hidden' : 'visible',
            }}
          >
            {skill}
          </button>
        ))}
      </div>
      {hidden.length > 0 && (
        <button
          type="button"
          onClick={() => setShowAll((prev) => !prev)}
          style={{ background: 'none', border: 'none', color: 'var(--color-primary)', fontSize: 13, fontWeight: 600, padding: 0, marginTop: 10, cursor: 'pointer' }}
        >
          {showAll
            ? 'Show less'
            : `Show more (${hidden.length})${hiddenSelected > 0 ? ` · ${hiddenSelected} selected` : ''}`}
        </button>
      )}
    </div>
  )
}

export default function RoleApplicants() {
  const { roleId } = useParams()
  // Set by the dashboard's note links, to the candidate the note is about.
  const [searchParams] = useSearchParams()
  const noteCandidateId = searchParams.get('candidate')
  const openedNotesRef = useRef(null)
  const { user } = useAuth()

  const [role, setRole] = useState(null)
  const [applications, setApplications] = useState([])
  const [pipelineStages, setPipelineStages] = useState([])
  const [notesByCandidate, setNotesByCandidate] = useState({})
  const [activityByCandidate, setActivityByCandidate] = useState({})
  const [questionsByCandidate, setQuestionsByCandidate] = useState({})
  const [askingQuestionForApp, setAskingQuestionForApp] = useState(null)
  const [hires, setHires] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusError, setStatusError] = useState('')
  const [updatingId, setUpdatingId] = useState(null)
  const [activeSkills, setActiveSkills] = useState(new Set())
  const [pendingRejectionId, setPendingRejectionId] = useState(null)
  const [messagingApplication, setMessagingApplication] = useState(null)
  const [messageSent, setMessageSent] = useState(false)
  const [notesOpenIds, setNotesOpenIds] = useState(new Set())
  const [activityOpenIds, setActivityOpenIds] = useState(new Set())
  const [videoOpenIds, setVideoOpenIds] = useState(new Set())
  const [addingStageId, setAddingStageId] = useState(null)
  const [newStageDraft, setNewStageDraft] = useState('')
  const [showManageStages, setShowManageStages] = useState(false)
  const [reopening, setReopening] = useState(false)
  const [reopenError, setReopenError] = useState('')
  // Per-employer (not per-role) and permanent, same localStorage-backed
  // dismissal pattern as the candidate/employer dashboard cards — the key
  // is keyed on user.id alone, with no role id in it, so dismissing it once
  // on any role's applicants page keeps it hidden on every other role's
  // applicants page too.
  const [askQuestionBannerDismissed, setAskQuestionBannerDismissed] = useState(
    () => user?.id && localStorage.getItem(`mellow_ask_question_banner_dismissed_${user.id}`) === '1',
  )

  useEffect(() => {
    if (!user?.id) return
    setAskQuestionBannerDismissed(localStorage.getItem(`mellow_ask_question_banner_dismissed_${user.id}`) === '1')
  }, [user?.id])

  function dismissAskQuestionBanner() {
    if (!user?.id) return
    localStorage.setItem(`mellow_ask_question_banner_dismissed_${user.id}`, '1')
    setAskQuestionBannerDismissed(true)
  }

  useEffect(() => {
    if (!user) return

    async function load() {
      const { employerId } = await resolveEmployerId(user.id)
      if (!employerId) {
        setError('Role not found.')
        setLoading(false)
        return
      }

      // Everything is requested at once, except the activity log, which needs
      // the applicants first. Nothing is shown or written until the role is
      // confirmed to be this company's. (.then() is what sends a query.)
      const appsRequest = supabase
        .from('applications')
        .select(
          'id, status, custom_stage_id, applied_at, viewed_at, candidate_profiles(id, user_id, username, full_name, avatar_url, job_title, current_company, skills, years_of_experience, availability, intro_video_url, intro_video_width, intro_video_height, candidate_videos(id, label, video_url, description, created_at))',
        )
        .eq('role_id', roleId)
        .order('applied_at', { ascending: false })
        .then((result) => result)

      const activityRequest = appsRequest.then(({ data }) => {
        const candidateIds = (data || []).map((a) => a.candidate_profiles?.id).filter(Boolean)
        if (candidateIds.length === 0) return { data: [] }
        return supabase
          .from('candidate_activity_log')
          .select('id, candidate_id, event_type, detail, created_at')
          .eq('employer_id', employerId)
          .in('candidate_id', candidateIds)
          .or(`role_id.eq.${roleId},role_id.is.null`)
          .order('created_at', { ascending: false })
      })

      const [
        { data: roleRow, error: roleError },
        { data: apps, error: appsError },
        { data: stagesData },
        { data: notes },
        { data: activity },
        { data: hireRows },
        { data: questions },
      ] = await Promise.all([
        supabase
          .from('roles')
          .select('id, title, employer_id, view_count, status')
          .eq('id', roleId)
          .eq('employer_id', employerId)
          .maybeSingle(),
        appsRequest,
        supabase.from('role_pipeline_stages').select('id, name, position').eq('role_id', roleId).order('position', { ascending: true }),
        supabase
          .from('candidate_notes')
          .select('id, candidate_id, author_email, body, created_at')
          .eq('role_id', roleId)
          .order('created_at', { ascending: false }),
        activityRequest,
        supabase.from('hires').select('candidate_id, confirmed_at').eq('role_id', roleId),
        supabase.from('video_questions').select('*').eq('role_id', roleId).order('asked_at', { ascending: false }),
      ])

      if (roleError || !roleRow) {
        setError('Role not found.')
        setLoading(false)
        return
      }
      setRole(roleRow)

      if (appsError) {
        setError(appsError.message)
        setLoading(false)
        return
      }
      setApplications(apps || [])

      const seededStages = await ensureBuiltinStages(supabase, roleId, stagesData || [])
      setPipelineStages(seededStages)
      const patchedApps = await backfillBuiltinStageIds(supabase, roleId, apps || [], seededStages)
      setApplications(patchedApps)

      const noteMap = {}
      ;(notes || []).forEach((n) => {
        if (!noteMap[n.candidate_id]) noteMap[n.candidate_id] = []
        noteMap[n.candidate_id].push(n)
      })
      setNotesByCandidate(noteMap)

      const activityMap = {}
      ;(activity || []).forEach((e) => {
        if (!activityMap[e.candidate_id]) activityMap[e.candidate_id] = []
        activityMap[e.candidate_id].push(e)
      })
      setActivityByCandidate(activityMap)

      const questionMap = {}
      ;(questions || []).forEach((q) => {
        if (!questionMap[q.candidate_id]) questionMap[q.candidate_id] = []
        questionMap[q.candidate_id].push(q)
      })
      setQuestionsByCandidate(questionMap)

      setHires(hireRows || [])
      setLoading(false)
    }

    load()
  }, [user, roleId])

  // Once the pipeline is in, opens that candidate's notes and brings their card
  // into view. Only once, so closing the notes or scrolling away sticks.
  useEffect(() => {
    if (loading || !noteCandidateId || openedNotesRef.current === noteCandidateId) return
    const application = applications.find((a) => a.candidate_profiles?.id === noteCandidateId)
    if (!application) return
    openedNotesRef.current = noteCandidateId
    setNotesOpenIds((prev) => new Set(prev).add(application.id))
    requestAnimationFrame(() => document.getElementById(`applicant-${application.id}`)?.scrollIntoView())
  }, [loading, noteCandidateId, applications])

  const allSkills = useMemo(() => {
    // One chip per skill ignoring case, labelled with the first spelling seen.
    const byKey = new Map()
    applications.forEach((a) =>
      splitSkills(a.candidate_profiles?.skills).forEach((s) => {
        if (!byKey.has(s.toLowerCase())) byKey.set(s.toLowerCase(), s)
      }),
    )
    return Array.from(byKey.values()).sort()
  }, [applications])

  const filtered = useMemo(() => {
    if (activeSkills.size === 0) return applications
    const wanted = new Set([...activeSkills].map((s) => s.toLowerCase()))
    return applications.filter((a) => splitSkills(a.candidate_profiles?.skills).some((s) => wanted.has(s.toLowerCase())))
  }, [applications, activeSkills])

  function toggleSkill(skill) {
    setActiveSkills((prev) => {
      const next = new Set(prev)
      if (next.has(skill)) next.delete(skill)
      else next.add(skill)
      return next
    })
  }

  function toggleOpen(setter, id) {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Prepends a synthetic activity-log entry to a candidate's timeline the
  // moment an action succeeds, so the panel reflects it immediately instead
  // of only after the next full page load (the real row — inserted by a DB
  // trigger, see migration 0057 — is what a reload will show; this is just
  // client-side to close that gap for the rest of the current session).
  function prependActivity(candidateId, event) {
    setActivityByCandidate((prev) => ({
      ...prev,
      [candidateId]: [
        { id: `local-${Date.now()}-${Math.random()}`, created_at: new Date().toISOString(), ...event },
        ...(prev[candidateId] || []),
      ],
    }))
  }

  // The employer's personal shortlist (used by Talent Feed and
  // /employer/shortlist) is a separate table from an application's status.
  // Setting an application to "Shortlisted" here — or moving it away from
  // that status — keeps the shortlist table in sync so both reflect the
  // same state. Custom pipeline stages never touch this: they only ever set
  // status back to 'reviewing', which this already treats as "not shortlisted".
  // Returns which of the two (if either) actually happened, so the caller
  // can reflect it in the activity timeline right away.
  async function syncShortlist(candidateId, newStatus, previousStatus) {
    if (!role?.employer_id || !candidateId) return null
    if (newStatus === 'shortlisted' && previousStatus !== 'shortlisted') {
      const { data } = await supabase
        .from('shortlists')
        .upsert(
          { employer_id: role.employer_id, candidate_id: candidateId, role_id: role.id },
          { onConflict: 'employer_id,candidate_id,role_id', ignoreDuplicates: true },
        )
        .select()
        .maybeSingle()
      discardCachedPages({ keep: KEEP_ROLE_LIST })
      // ignoreDuplicates means an already-shortlisted candidate (e.g.
      // bounced through "reviewing" and back) returns no row here, so this
      // only ever fires for a genuinely new shortlist entry — otherwise
      // they'd get a duplicate notification every time.
      if (data) {
        notify('shortlist-notification', { shortlistId: data.id })
        return 'shortlisted'
      }
      return null
    } else if (previousStatus === 'shortlisted' && newStatus !== 'shortlisted') {
      await supabase
        .from('shortlists')
        .delete()
        .eq('employer_id', role.employer_id)
        .eq('candidate_id', candidateId)
        .eq('role_id', role.id)
      discardCachedPages({ keep: KEEP_ROLE_LIST })
      return 'unshortlisted'
    }
    return null
  }

  // Creates a custom stage from the "+ Add custom stage" option in an
  // applicant card's dropdown (see the select's onChange below) — the new
  // stage is appended (last position, right before Rejected) to the shared
  // pipelineStages list, which makes it show up in every applicant card's
  // dropdown on this role immediately, and this candidate is moved into it
  // right away since that's the natural intent of adding a stage from a
  // specific candidate's dropdown. The employer can freely reorder it
  // afterward from Manage Stages.
  //
  // The id is generated client-side and sent explicitly on insert (Postgres
  // only applies a column's default when it's omitted, so this is a normal,
  // valid insert) specifically so pipelineStages and this candidate's
  // custom_stage_id can both be set optimistically, in the same synchronous
  // update, the moment Enter is pressed — without it, there's a real gap
  // (the insert, then a separate update) during which the dropdown falls
  // back to showing the underlying status ("Reviewing") until both
  // requests resolve, which is what this fixes.
  async function submitNewStage(applicationId) {
    const name = newStageDraft.trim()
    setAddingStageId(null)
    setNewStageDraft('')
    if (!name) return

    const application = applications.find((a) => a.id === applicationId)
    const originalStatus = application?.status
    const originalCustomStageId = application?.custom_stage_id ?? null

    const nextPosition = pipelineStages.length > 0 ? Math.max(...pipelineStages.map((s) => s.position)) + 1 : 0
    const stageId = crypto.randomUUID()

    setPipelineStages((prev) => [...prev, { id: stageId, name, position: nextPosition }])
    setApplications((prev) =>
      prev.map((a) => (a.id === applicationId ? { ...a, status: 'reviewing', custom_stage_id: stageId } : a)),
    )

    const { error: insertError } = await supabase
      .from('role_pipeline_stages')
      .insert({ id: stageId, role_id: role.id, name, position: nextPosition })

    if (insertError) {
      setPipelineStages((prev) => prev.filter((s) => s.id !== stageId))
      setApplications((prev) =>
        prev.map((a) =>
          a.id === applicationId ? { ...a, status: originalStatus, custom_stage_id: originalCustomStageId } : a,
        ),
      )
      return
    }
    discardCachedPages({ keep: KEEP_ROLE_LIST })

    await changeStatus(applicationId, `custom:${stageId}`, { previousStatus: originalStatus, customStageName: name })
  }

  // stageName lets a caller that already knows the target stage's name
  // (submitNewStage, right after creating it) pass it through directly
  // instead of this looking it up in pipelineStages — that lookup would
  // otherwise run against a stale closure of pipelineStages captured
  // before the new stage's own setPipelineStages call had actually been
  // rendered (there's no await between the two calls), so the activity
  // log entry would fall back to the underlying status ("Reviewing")
  // and stay wrong until a reload re-read the correct label from the DB.
  // Returns whether the update actually succeeded — confirmRejection below
  // only fires the rejection email when it did, rather than unconditionally
  // (which would otherwise send a candidate a "you weren't selected" email
  // for a status change that never actually took effect).
  async function changeStatus(applicationId, rawValue, options = {}) {
    const application = applications.find((a) => a.id === applicationId)
    const previousStatus = options.previousStatus ?? application?.status
    const { status, customStageId } = parseStageValue(rawValue, role.id, pipelineStages)
    setUpdatingId(applicationId)
    setStatusError('')
    const { data, error: updateError } = await supabase
      .from('applications')
      .update({ status, custom_stage_id: customStageId })
      .eq('id', applicationId)
      .select()
      .single()
    if (!updateError) {
      discardCachedPages({ keep: KEEP_ROLE_LIST })
      setApplications((prev) =>
        prev.map((a) => (a.id === applicationId ? { ...a, status: data.status, custom_stage_id: data.custom_stage_id } : a)),
      )
      const candidateId = application?.candidate_profiles?.id
      if (candidateId) {
        const stageLabel = customStageId
          ? options.customStageName || pipelineStages.find((s) => s.id === customStageId)?.name || STATUS_LABELS[status]
          : STATUS_LABELS[status]
        prependActivity(candidateId, { event_type: 'status_changed', detail: stageLabel })
      }
      const shortlistChange = await syncShortlist(candidateId, status, previousStatus)
      if (candidateId && shortlistChange) {
        prependActivity(candidateId, { event_type: shortlistChange })
      }
      if (isGenuineCustomStage(customStageId, role.id)) {
        notify('custom-stage-notification', { applicationId })
      }
    } else {
      setStatusError("Could not update that applicant's status — please try again.")
    }
    setUpdatingId(null)
    return !updateError
  }

  // A deleted stage's candidates land on whichever neighboring stage
  // ManageStagesModal picked as the destination (it also already moved them
  // there in the DB) — this mirrors that into local state and, since the
  // destination might be the builtin Shortlisted stage (or the candidate
  // might be leaving it), runs the same shortlist-table sync a normal
  // status change would.
  function handleStageDeleted(stageId, destination) {
    const destStatus = statusForStage(destination, role.id)
    const affected = applications.filter((a) => a.custom_stage_id === stageId)
    setApplications((prev) =>
      prev.map((a) => (a.custom_stage_id === stageId ? { ...a, status: destStatus, custom_stage_id: destination.id } : a)),
    )
    const destIsGenuineCustomStage = isGenuineCustomStage(destination.id, role.id)
    affected.forEach((a) => {
      const candidateId = a.candidate_profiles?.id
      if (!candidateId) return
      prependActivity(candidateId, { event_type: 'status_changed', detail: destination.name })
      syncShortlist(candidateId, destStatus, a.status).then((change) => {
        if (change) prependActivity(candidateId, { event_type: change })
      })
      if (destIsGenuineCustomStage) {
        notify('custom-stage-notification', { applicationId: a.id })
      }
    })
  }

  function handleStatusSelect(applicationId, rawValue) {
    const { status } = parseStageValue(rawValue, role.id, pipelineStages)
    if (status === 'rejected') {
      setPendingRejectionId(applicationId)
      return
    }
    setPendingRejectionId(null)
    changeStatus(applicationId, rawValue)
  }

  async function confirmRejection(applicationId, shouldNotify) {
    const succeeded = await changeStatus(applicationId, 'rejected')
    if (succeeded && shouldNotify) {
      notify('rejection-notification', { applicationId })
    }
    setPendingRejectionId(null)
  }

  // Opening a candidate's profile from the applicant list is what counts as
  // "viewed" — regardless of whether they go on to watch the intro video.
  // Marked optimistically so the New badge clears instantly; the write is
  // fire-and-forget since a failure here shouldn't block navigation. Actual
  // navigation now happens via the avatar/name Link itself (only those are
  // clickable to the profile — see the card markup below), so this is just
  // the view-tracking side effect fired alongside that link's own click.
  function markProfileViewed(a) {
    if (!a.viewed_at) {
      const now = new Date().toISOString()
      setApplications((prev) => prev.map((x) => (x.id === a.id ? { ...x, viewed_at: now } : x)))
      supabase
        .from('applications')
        .update({ viewed_at: now })
        .eq('id', a.id)
        // Only the dashboard counts what's been viewed.
        .then(() => discardCachedPages({ only: ['employer'] }))
    }
  }

  async function handleReopenRole() {
    setReopenError('')
    setReopening(true)
    const { data, error: reopenErr } = await supabase
      .from('roles')
      .update({ status: 'open' })
      .eq('id', role.id)
      .select()
      .single()
    if (reopenErr) {
      setReopenError('Could not reopen this role — please try again.')
    } else {
      discardCachedPages({ keep: ['team', 'new-role'] })
      setRole((prev) => ({ ...prev, ...data }))
    }
    setReopening(false)
  }

  if (loading) return <PageLoading />

  if (error) {
    return (
      <div className="section" style={{ textAlign: 'center' }}>
        <img src="/Collaborate.PNG" alt="" style={{ width: '100%', maxWidth: 220, margin: '0 auto', display: 'block' }} />
        <p className="form-error" style={{ marginTop: 28 }}>{error}</p>
      </div>
    )
  }

  return (
    <div className="section">
      <Link to="/employer/roles" style={{ fontSize: 13, color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>
        ← Manage roles
      </Link>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
        <h1 style={{ fontSize: 28 }}>Applicants for {role.title}</h1>
        <button type="button" className="btn btn-ghost" style={{ fontSize: 13, padding: '8px 14px' }} onClick={() => setShowManageStages(true)}>
          Manage stages
        </button>
      </div>

      {applications.length > 0 && !askQuestionBannerDismissed && (
        <div
          className="card"
          style={{
            marginTop: 16,
            padding: '14px 20px',
            background: '#EEF4FF',
            border: 'none',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 16,
          }}
        >
          <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>
            Want to know more about a candidate? Ask them a video question — they record their answer and you watch
            it when you’re ready.
          </p>
          <button
            type="button"
            onClick={dismissAskQuestionBanner}
            aria-label="Dismiss ask a video question banner"
            style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: 'var(--color-text-muted)', lineHeight: 1, flexShrink: 0 }}
          >
            ×
          </button>
        </div>
      )}

      {(role.status === 'paused' || role.status === 'closed') && (
        <div
          className="card"
          style={
            role.status === 'paused'
              ? { marginTop: 16, padding: '14px 20px', background: '#fff6e0', border: '1px solid #f5d889', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }
              : { marginTop: 16, padding: '14px 20px', background: 'var(--color-bg-soft)', border: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }
          }
        >
          <div>
            <p style={{ fontSize: 14, fontWeight: 700, color: role.status === 'paused' ? '#8a6100' : 'var(--color-text-muted)' }}>
              {role.status === 'paused'
                ? 'This role is currently paused. Candidates cannot apply until you reopen it.'
                : 'This role is closed. No further applications are being accepted.'}
            </p>
            {reopenError && <p className="form-error" style={{ marginTop: 8 }}>{reopenError}</p>}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            style={{ flexShrink: 0 }}
            onClick={handleReopenRole}
            disabled={reopening}
          >
            {reopening ? 'Reopening…' : 'Reopen role'}
          </button>
        </div>
      )}

      <RoleAnalyticsPanel role={role} applications={applications} hires={hires} />

      {statusError && <p className="form-error" style={{ marginTop: 12 }}>{statusError}</p>}

      {messageSent && (
        <p style={{ marginTop: 12, fontSize: 14, fontWeight: 600, color: '#0f7a3d' }}>Message sent</p>
      )}

      {applications.length === 0 ? (
        <EmptyState
          heading="No applicants yet"
          body="Applications will show up here as talent applies to this role."
          illustration="/Collaborate2.png"
        />
      ) : (
        <>
          {allSkills.length > 0 && <SkillFilter skills={allSkills} activeSkills={activeSkills} onToggle={toggleSkill} />}

          {filtered.length === 0 ? (
            <p style={{ marginTop: 32, color: 'var(--color-text-muted)' }}>No applicants match that filter.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 24, maxWidth: 760 }}>
              {filtered.map((a) => {
                const c = a.candidate_profiles
                if (!c) return null
                const unviewed = !a.viewed_at
                const customStage = a.custom_stage_id ? pipelineStages.find((s) => s.id === a.custom_stage_id) : null
                const badgeLabel = customStage ? customStage.name : STATUS_LABELS[a.status]
                const badgeColors = customStage ? stageBadgeColor(customStage, role.id) : STATUS_COLORS[a.status]
                const candidateSkills = splitSkills(c.skills)
                const candidateNotes = notesByCandidate[c.id] || []
                const events = activityByCandidate[c.id] || []
                const candidateQuestions = questionsByCandidate[c.id] || []
                const notesOpen = notesOpenIds.has(a.id)
                const activityOpen = activityOpenIds.has(a.id)
                const videoOpen = videoOpenIds.has(a.id) && Boolean(c.intro_video_url)
                return (
                  <div
                    key={a.id}
                    id={`applicant-${a.id}`}
                    className="card"
                    style={{ padding: 20, position: 'relative', scrollMarginTop: 16 }}
                  >
                    <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Link
                        to={`/profile/${c.username || c.id}`}
                        onClick={() => markProfileViewed(a)}
                        style={{ position: 'relative', flexShrink: 0, lineHeight: 0 }}
                      >
                        <CandidateAvatar avatarUrl={c.avatar_url} fullName={c.full_name} size={52} />
                        {unviewed && (
                          <span
                            aria-label="Unviewed applicant"
                            style={{
                              position: 'absolute',
                              top: -2,
                              right: -2,
                              width: 12,
                              height: 12,
                              borderRadius: '50%',
                              background: 'var(--color-primary)',
                              border: '2px solid #fff',
                            }}
                          />
                        )}
                      </Link>

                      <div style={{ flex: 1, minWidth: 200 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Link
                            to={`/profile/${c.username || c.id}`}
                            onClick={() => markProfileViewed(a)}
                            style={{ fontWeight: 700, fontSize: 16, color: 'inherit', textDecoration: 'none' }}
                          >
                            {c.full_name}
                          </Link>
                          <span className="tag" style={{ fontSize: 11, ...badgeColors }}>
                            {badgeLabel}
                          </span>
                          {c.intro_video_url && (
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '4px 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                              aria-expanded={videoOpen}
                              aria-label={`${videoOpen ? 'Hide' : 'Watch'} ${c.full_name}'s profile video`}
                              onClick={() => toggleOpen(setVideoOpenIds, a.id)}
                            >
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M8 5v14l11-7z" />
                              </svg>
                              {videoOpen ? 'Hide video' : 'Watch video'}
                            </button>
                          )}
                          <WorkVideoButton videos={c.candidate_videos} candidateName={c.full_name} />
                        </div>
                        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          {c.current_company ? `${c.job_title} at ${c.current_company}` : c.job_title}
                          {c.years_of_experience && ` · ${c.years_of_experience}`}
                        </p>
                        <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          Applied {formatRelativeTime(a.applied_at)}
                        </p>
                        {(candidateSkills.length > 0 || c.availability) && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                            {c.availability && (
                              <span className="tag" style={{ fontSize: 11, background: '#e3f9e9', color: '#0f7a3d' }}>
                                Available: {c.availability}
                              </span>
                            )}
                            {candidateSkills.slice(0, 4).map((s) => (
                              <span key={s} className="tag" style={{ fontSize: 11 }}>
                                {s}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', minWidth: 0, maxWidth: '100%' }}>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ padding: '8px 12px' }}
                          onClick={() => setMessagingApplication(a)}
                        >
                          Message
                        </button>
                        {(() => {
                          const { canAsk, reason } = getAskQuestionAvailability(questionsByCandidate[c.id] || [])
                          return (
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '8px 12px' }}
                              disabled={!canAsk}
                              title={
                                reason ||
                                'Send a video question to this candidate and receive their recorded answer. Limit 2 questions per candidate.'
                              }
                              onClick={() => setAskingQuestionForApp(a)}
                            >
                              Ask a question
                            </button>
                          )
                        })()}
                        {addingStageId === a.id ? (
                          <input
                            autoFocus
                            className="input"
                            placeholder="New stage name…"
                            value={newStageDraft}
                            onChange={(e) => setNewStageDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                submitNewStage(a.id)
                              } else if (e.key === 'Escape') {
                                setAddingStageId(null)
                                setNewStageDraft('')
                              }
                            }}
                            onBlur={() => submitNewStage(a.id)}
                            style={{ width: 160, maxWidth: '100%', padding: '8px 12px' }}
                          />
                        ) : (
                          <select
                            className="input"
                            value={pendingRejectionId === a.id ? 'rejected' : stageValueFor(a)}
                            disabled={updatingId === a.id}
                            onChange={(e) => {
                              if (e.target.value === ADD_CUSTOM_STAGE_VALUE) {
                                setAddingStageId(a.id)
                                setNewStageDraft('')
                                return
                              }
                              handleStatusSelect(a.id, e.target.value)
                            }}
                            style={{ width: 'auto', maxWidth: '100%', padding: '8px 12px' }}
                          >
                            <option value="applied">{STATUS_LABELS.applied}</option>
                            {[...pipelineStages]
                              .sort((s1, s2) => s1.position - s2.position)
                              .map((s) => (
                                <option key={s.id} value={`custom:${s.id}`}>
                                  {s.name}
                                </option>
                              ))}
                            <option value="rejected">{STATUS_LABELS.rejected}</option>
                            <option value={ADD_CUSTOM_STAGE_VALUE}>+ Add custom stage</option>
                          </select>
                        )}
                      </div>
                    </div>

                    {/* Playing counts as viewing the applicant, the same as opening
                        their profile: markProfileViewed clears the New dot. */}
                    {videoOpen && (
                      <div style={{ marginTop: 14 }}>
                        <ApplicantVideoPlayer
                          url={c.intro_video_url}
                          width={c.intro_video_width}
                          height={c.intro_video_height}
                          onPlay={() => markProfileViewed(a)}
                        />
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '6px 10px', fontSize: 12 }}
                        onClick={() => toggleOpen(setNotesOpenIds, a.id)}
                      >
                        {notesOpen ? 'Hide notes' : `Notes${candidateNotes.length > 0 ? ` (${candidateNotes.length})` : ''}`}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '6px 10px', fontSize: 12 }}
                        onClick={() => toggleOpen(setActivityOpenIds, a.id)}
                      >
                        {activityOpen ? 'Hide activity' : `Activity${events.length > 0 ? ` (${events.length})` : ''}`}
                      </button>
                    </div>

                    {notesOpen && (
                      <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--color-border)' }}>
                        <CandidateNotesThread
                          employerId={role.employer_id}
                          candidateId={c.id}
                          roleId={role.id}
                          userId={user.id}
                          userEmail={user.email}
                          notes={candidateNotes}
                          onPosted={(posted) => {
                            setNotesByCandidate((prev) => ({ ...prev, [c.id]: [posted, ...(prev[c.id] || [])] }))
                            prependActivity(c.id, {
                              event_type: 'note_added',
                              detail: `${posted.author_email}: ${posted.body.slice(0, 120)}`,
                            })
                          }}
                        />
                      </div>
                    )}

                    {activityOpen && (
                      <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--color-border)' }}>
                        <CandidateActivityTimeline events={events} />
                      </div>
                    )}

                    {candidateQuestions.length > 0 && (
                      <div
                        style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: 10 }}
                      >
                        <p style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-muted)' }}>Video questions</p>
                        {candidateQuestions.map((q) => {
                          const displayStatus = q.status === 'pending' && isPastDeadline(q.asked_at) ? 'expired' : q.status
                          const remaining = daysLeftToAnswer(q.asked_at)
                          return (
                            <div key={q.id} className="card" style={{ padding: 12, background: 'var(--color-bg-soft)', border: 'none' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                                <p style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>{q.question_text}</p>
                                <span className="tag" style={{ fontSize: 10, flexShrink: 0, ...QUESTION_STATUS_COLORS[displayStatus] }}>
                                  {QUESTION_STATUS_LABELS[displayStatus]}
                                </span>
                              </div>
                              <p style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 6 }}>
                                Asked {formatRelativeTime(q.asked_at)}
                                {q.answered_at && ` · Answered ${formatRelativeTime(q.answered_at)}`}
                                {displayStatus === 'pending' && ` · ${remaining} day${remaining === 1 ? '' : 's'} left to respond`}
                              </p>
                              {displayStatus === 'answered' && q.answer_video_url && (
                                <div style={{ marginTop: 8, maxWidth: 220 }}>
                                  <VideoPlayCard url={q.answer_video_url} format="horizontal" />
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {pendingRejectionId === a.id && (
                      <div
                        className="card"
                        style={{ marginTop: 16, padding: '14px 18px', background: 'var(--color-bg-soft)', border: 'none' }}
                      >
                        <p style={{ fontSize: 14, fontWeight: 600 }}>
                          Would you like to notify them that you have decided to move forward with other
                          talent?
                        </p>
                        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={updatingId === a.id}
                            onClick={() => confirmRejection(a.id, true)}
                          >
                            Yes, send email
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            disabled={updatingId === a.id}
                            onClick={() => confirmRejection(a.id, false)}
                          >
                            No
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {messagingApplication && (
        <QuickMessageModal
          recipientUserId={messagingApplication.candidate_profiles?.user_id}
          recipientLabel={messagingApplication.candidate_profiles?.full_name}
          onClose={() => setMessagingApplication(null)}
          onSent={(message) => {
            setMessageSent(true)
            setTimeout(() => setMessageSent(false), 3000)
            const candidateId = messagingApplication?.candidate_profiles?.id
            if (candidateId) {
              prependActivity(candidateId, { event_type: 'message_sent', detail: (message?.body || '').slice(0, 140) })
            }
          }}
        />
      )}

      {showManageStages && (
        <ManageStagesModal
          roleId={role.id}
          stages={pipelineStages}
          applications={applications}
          onClose={() => setShowManageStages(false)}
          onStagesUpdated={setPipelineStages}
          onStageDeleted={handleStageDeleted}
        />
      )}

      {askingQuestionForApp && (
        <AskQuestionModal
          employerId={role.employer_id}
          candidateId={askingQuestionForApp.candidate_profiles.id}
          roleId={role.id}
          candidateLabel={askingQuestionForApp.candidate_profiles.full_name}
          questionNumber={(questionsByCandidate[askingQuestionForApp.candidate_profiles.id] || []).length + 1}
          onClose={() => setAskingQuestionForApp(null)}
          onSent={(question) => {
            setQuestionsByCandidate((prev) => ({
              ...prev,
              [question.candidate_id]: [question, ...(prev[question.candidate_id] || [])],
            }))
          }}
        />
      )}
    </div>
  )
}
