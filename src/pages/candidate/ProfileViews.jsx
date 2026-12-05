import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext.jsx'
import { supabase } from '../../lib/supabase.js'
import { formatRelativeTime } from '../../lib/roleFormat.js'
import EmptyState from '../../components/EmptyState.jsx'
import PageLoading from '../../components/PageLoading.jsx'
import { cacheStamp, getCachedPage, setCachedPage } from '../../lib/dashboardCache.js'

export default function ProfileViews() {
  const { user } = useAuth()
  const cacheKey = user ? `profile-views:${user.id}` : null
  const cached = cacheKey ? getCachedPage(cacheKey) : null
  const [entries, setEntries] = useState(cached?.entries ?? [])
  // Only a first visit shows the loading state. A return visit shows what was
  // saved while load() refreshes it.
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!user) return

    async function load() {
      const stamp = cacheStamp()
      const { data: candidate, error: candidateError } = await supabase
        .from('candidate_profiles')
        .select('id')
        .eq('user_id', user.id)
        .maybeSingle()

      if (candidateError) {
        setError(candidateError.message)
        setLoading(false)
        return
      }
      if (!candidate) {
        setLoading(false)
        return
      }

      const { data: views, error: viewsError } = await supabase
        .from('profile_views')
        .select('id, viewed_at, viewer_id')
        .eq('candidate_id', candidate.id)
        .order('viewed_at', { ascending: false })

      if (viewsError) {
        setError(viewsError.message)
        setLoading(false)
        return
      }

      const viewerIds = Array.from(new Set((views || []).map((v) => v.viewer_id).filter(Boolean)))
      if (viewerIds.length === 0) {
        setEntries([])
        setLoading(false)
        setCachedPage(cacheKey, { entries: [] }, stamp)
        return
      }

      const { data: employers, error: employersError } = await supabase
        .from('employer_profiles')
        .select('user_id, company_name, logo_url, company_slug')
        .in('user_id', viewerIds)
      // A failed refresh leaves the saved list on screen rather than emptying it.
      if (employersError && cached) return

      const employerByUserId = Object.fromEntries((employers || []).map((e) => [e.user_id, e]))

      // Grouped by viewer — the dashboard's own "what's new" feed already
      // dedupes the identical underlying data (one employer refreshing a
      // profile repeatedly shouldn't read as several separate visits), but
      // this page previously didn't, so the same company could appear
      // over and over.
      const byViewer = new Map()
      ;(views || []).forEach((v) => {
        const existing = byViewer.get(v.viewer_id)
        if (existing) {
          existing.count += 1
          if (v.viewed_at > existing.viewed_at) existing.viewed_at = v.viewed_at
        } else {
          byViewer.set(v.viewer_id, { id: v.id, viewed_at: v.viewed_at, viewer_id: v.viewer_id, count: 1 })
        }
      })
      const grouped = Array.from(byViewer.values()).sort((a, b) => new Date(b.viewed_at) - new Date(a.viewed_at))

      const rows = grouped.map((v) => ({ ...v, employer: employerByUserId[v.viewer_id] }))
      setEntries(rows)
      setLoading(false)
      if (!employersError) setCachedPage(cacheKey, { entries: rows }, stamp)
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

  const visibleEntries = entries.filter((entry) => entry.employer)

  return (
    <div className="section">
      <h1 style={{ fontSize: 28 }}>Profile views</h1>

      {visibleEntries.length === 0 ? (
        <EmptyState
          heading="No profile views yet"
          body="Keep your profile strong and employers will find you."
          illustration="/Easy_stuff.png"
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 28, maxWidth: 640 }}>
          {visibleEntries.map((entry) => {
            const employer = entry.employer
            return (
              <div key={entry.id} className="card" style={{ padding: 20, display: 'flex', alignItems: 'center', gap: 16 }}>
                {(() => {
                  const logo = employer.logo_url ? (
                    <img
                      src={employer.logo_url}
                      alt={employer.company_name}
                      style={{ width: 48, height: 48, objectFit: 'contain', borderRadius: 8, background: 'var(--color-bg-soft)', flexShrink: 0 }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: 8,
                        background: 'var(--color-bg-soft)',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--color-primary)',
                        fontWeight: 700,
                      }}
                    >
                      {employer.company_name?.[0]?.toUpperCase() || '?'}
                    </div>
                  )
                  return employer.company_slug ? (
                    <Link to={`/company/${employer.company_slug}`} style={{ flexShrink: 0, lineHeight: 0 }}>
                      {logo}
                    </Link>
                  ) : (
                    logo
                  )
                })()}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontWeight: 700, fontSize: 16 }}>{employer.company_name}</p>
                  <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 2 }}>
                    Viewed {formatRelativeTime(entry.viewed_at)}
                    {entry.count > 1 && ` · ${entry.count} times`}
                  </p>
                </div>
                {employer.company_slug && (
                  <Link to={`/company/${employer.company_slug}`} className="btn btn-ghost" style={{ flexShrink: 0 }}>
                    View company
                  </Link>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
