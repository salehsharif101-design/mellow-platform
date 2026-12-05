import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { resolveEmployerId } from '../../lib/employerAccess.js'
import { formatRelativeTime } from '../../lib/roleFormat.js'
import { CUSTOM_STAGE_COLOR } from '../../lib/pipelineStages.js'
import CandidateAvatar from '../../components/CandidateAvatar.jsx'
import EmptyState from '../../components/EmptyState.jsx'
import PageLoading from '../../components/PageLoading.jsx'
import { cacheStamp, getCachedPage, setCachedPage } from '../../lib/dashboardCache.js'

const STATUS_LABELS = { applied: 'New', reviewing: 'Reviewing', shortlisted: 'Shortlisted', rejected: 'Rejected' }
const STATUS_COLORS = {
  applied: { background: 'var(--color-bg-soft)', color: 'var(--color-primary)' },
  reviewing: { background: '#fff6e0', color: '#8a6100' },
  shortlisted: { background: '#e3f9e9', color: '#0f7a3d' },
  rejected: { background: '#fdeceb', color: '#d92d20' },
}

// A cross-role index — deliberately read-only/navigational rather than a
// second place to change an application's status (RoleApplicants.jsx
// already owns that, per role; duplicating it here would just create two
// places that can drift out of sync).
export default function AllApplicants() {
  const { user } = useAuth()
  const navigate = useNavigate()

  const cacheKey = user ? `applicants:${user.id}` : null
  const cached = cacheKey ? getCachedPage(cacheKey) : null

  const [applications, setApplications] = useState(cached?.applications ?? [])
  // Only a first visit shows the loading state. A return visit shows what was
  // saved while load() refreshes it.
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!user) return

    async function load() {
      const stamp = cacheStamp()
      const { employerId } = await resolveEmployerId(user.id)
      if (!employerId) {
        setLoading(false)
        return
      }

      const { data: roles, error: rolesError } = await supabase.from('roles').select('id, title').eq('employer_id', employerId)
      // A failed refresh leaves the saved list on screen rather than emptying it.
      if (rolesError && cached) return
      const roleIds = (roles || []).map((r) => r.id)
      const roleTitleById = Object.fromEntries((roles || []).map((r) => [r.id, r.title]))

      if (roleIds.length === 0) {
        setApplications([])
        setLoading(false)
        if (!rolesError) setCachedPage(cacheKey, { applications: [] }, stamp)
        return
      }

      const { data: apps, error: appsError } = await supabase
        .from('applications')
        .select('id, status, custom_stage_id, applied_at, role_id, candidate_profiles(id, username, full_name, avatar_url, job_title)')
        .in('role_id', roleIds)
        .order('applied_at', { ascending: false })

      if (appsError) {
        setError(appsError.message)
      } else {
        // Custom stage names live on a per-role table, not on the
        // application row itself — without this join, an applicant sitting
        // in a renamed/custom stage showed the generic "Reviewing" label
        // here even though RoleApplicants.jsx (the per-role view) already
        // resolves and shows their real stage name.
        const { data: stages, error: stagesError } = await supabase.from('role_pipeline_stages').select('id, name').in('role_id', roleIds)
        const stageNameById = new Map((stages || []).map((s) => [s.id, s.name]))
        const rows = (apps || []).map((a) => ({
          ...a,
          roleTitle: roleTitleById[a.role_id],
          customStageName: a.custom_stage_id ? stageNameById.get(a.custom_stage_id) : null,
        }))
        setApplications(rows)
        if (!stagesError) setCachedPage(cacheKey, { applications: rows }, stamp)
      }

      setLoading(false)
    }

    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  if (loading) return <PageLoading />

  if (error) {
    return (
      <div className="section">
        <p className="form-error">{error}</p>
      </div>
    )
  }

  return (
    <div className="section">
      <h1 style={{ fontSize: 28 }}>All applicants</h1>

      {applications.length === 0 ? (
        <EmptyState
          heading="No applications yet"
          body="Applications will show up here as talent applies to your roles."
          illustration="/email-illustrations/Your_Requested_Is_Posted_v3.png"
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 28, maxWidth: 720 }}>
          {applications.map((a) => {
            const c = a.candidate_profiles
            if (!c) return null
            return (
              <div
                key={a.id}
                className="card"
                onClick={() => navigate(`/employer/roles/${a.role_id}/applicants`)}
                style={{ padding: 18, display: 'flex', alignItems: 'center', gap: 14, cursor: 'pointer' }}
              >
                <Link
                  to={`/profile/${c.username || c.id}`}
                  onClick={(e) => e.stopPropagation()}
                  style={{ flexShrink: 0, lineHeight: 0 }}
                >
                  <CandidateAvatar avatarUrl={c.avatar_url} fullName={c.full_name} size={44} />
                </Link>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <p style={{ fontWeight: 700, fontSize: 15 }}>{c.full_name}</p>
                    <span
                      className="tag"
                      style={{ fontSize: 11, ...(a.customStageName ? CUSTOM_STAGE_COLOR : STATUS_COLORS[a.status]) }}
                    >
                      {a.customStageName || STATUS_LABELS[a.status]}
                    </span>
                  </div>
                  <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 2 }}>
                    Applied for {a.roleTitle} · {formatRelativeTime(a.applied_at)}
                  </p>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
