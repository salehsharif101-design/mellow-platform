import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { resolveEmployerId } from '../../lib/employerAccess.js'
import { formatRelativeTime } from '../../lib/roleFormat.js'
import CandidateAvatar from '../../components/CandidateAvatar.jsx'
import EmptyState from '../../components/EmptyState.jsx'
import PageLoading from '../../components/PageLoading.jsx'
import SkillTags from '../../components/SkillTags.jsx'
import FilterPopover from '../../components/FilterPopover.jsx'
import { cacheStamp, getCachedPage, setCachedPage } from '../../lib/dashboardCache.js'

// Same single-choice row as the Match dropdown on the talent feed.
function RadioOption({ label, checked, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 4px', fontSize: 14, cursor: 'pointer' }}>
      <input type="radio" name="rejected-role" checked={checked} onChange={onChange} />
      {label}
    </label>
  )
}

export default function RejectedTalent() {
  const { user } = useAuth()
  const cacheKey = user ? `rejected:${user.id}` : null
  const cached = cacheKey ? getCachedPage(cacheKey) : null
  const [entries, setEntries] = useState(cached?.entries ?? [])
  // Only a first visit shows the loading state. A return visit shows what was
  // saved while load() refreshes it.
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState('')
  const [selectedRoleId, setSelectedRoleId] = useState(null)

  useEffect(() => {
    if (!user) return

    async function load() {
      const stamp = cacheStamp()
      const { employerId } = await resolveEmployerId(user.id)
      if (!employerId) {
        setLoading(false)
        return
      }

      const { data, error: appsError } = await supabase
        .from('applications')
        .select(
          'id, role_id, status_changed_at, applied_at, roles!inner(id, title, slug, status, employer_id), candidate_profiles(id, username, full_name, avatar_url, job_title, current_company, location, skills)',
        )
        .eq('roles.employer_id', employerId)
        .eq('status', 'rejected')
        .order('status_changed_at', { ascending: false })

      if (appsError) setError(appsError.message)
      else {
        setEntries(data || [])
        setCachedPage(cacheKey, { entries: data || [] }, stamp)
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

  // Group by role so each role's rejected candidates stay separate.
  const groups = []
  const groupByKey = new Map()
  entries.forEach((entry) => {
    const key = entry.role_id
    let group = groupByKey.get(key)
    if (!group) {
      group = { key, role: entry.roles, entries: [] }
      groupByKey.set(key, group)
      groups.push(group)
    }
    group.entries.push(entry)
  })

  // The dropdown lists every role that has rejected candidates; the first is
  // the default until another is picked.
  const selectedGroup = groups.find((g) => g.key === selectedRoleId) || groups[0]

  return (
    <div className="section">
      <h1 style={{ fontSize: 28 }}>Rejected talent</h1>

      {entries.length === 0 ? (
        <EmptyState
          heading="No rejected candidates yet"
          body="Once you decide not to move forward with an applicant, they'll show up here so you can keep track of your hiring pipeline."
          illustration="/plant.PNG"
        />
      ) : (
        <div style={{ marginTop: 32 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <FilterPopover label={selectedGroup.role?.title || 'Untitled role'} maxLabelWidth={200} panelWidth={260}>
              {({ close }) => (
                <>
                  <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6 }}>Show rejected for</p>
                  {groups.map((g) => (
                    <RadioOption
                      key={g.key}
                      label={`${g.role?.title || 'Untitled role'}${g.role?.status === 'paused' ? ' · Paused' : g.role?.status === 'closed' ? ' · Closed' : ''}`}
                      checked={g.key === selectedGroup.key}
                      onChange={() => {
                        setSelectedRoleId(g.key)
                        close()
                      }}
                    />
                  ))}
                </>
              )}
            </FilterPopover>
            <Link to={`/employer/roles/${selectedGroup.key}/applicants`} className="btn btn-primary">
              View applicants
            </Link>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              gap: 20,
              marginTop: 16,
            }}
          >
            {selectedGroup.entries.map((entry) => {
              const c = entry.candidate_profiles
              if (!c) return null
              return (
                <div key={entry.id} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                    <Link to={`/profile/${c.username || c.id}`} style={{ flexShrink: 0, lineHeight: 0 }}>
                      <CandidateAvatar avatarUrl={c.avatar_url} fullName={c.full_name} size={48} />
                    </Link>
                    <div style={{ minWidth: 0 }}>
                      <Link to={`/profile/${c.username || c.id}`} style={{ textDecoration: 'none' }}>
                        <h3 style={{ fontSize: 16 }}>{c.full_name}</h3>
                      </Link>
                      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 2 }}>
                        {c.current_company ? `${c.job_title} at ${c.current_company}` : c.job_title}
                        {c.location && ` · ${c.location}`}
                      </p>
                    </div>
                  </div>

                  {c.skills?.length > 0 && <SkillTags skills={c.skills} max={2} gap={6} tagStyle={{ fontSize: 12 }} />}

                  <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
                    Applied for{' '}
                    <Link
                      to={`/employer/roles/${entry.role_id}/applicants`}
                      style={{ color: 'var(--color-primary)', fontWeight: 600 }}
                    >
                      {entry.roles?.title}
                    </Link>
                  </p>
                  <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    Rejected {formatRelativeTime(entry.status_changed_at || entry.applied_at)}
                  </p>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
