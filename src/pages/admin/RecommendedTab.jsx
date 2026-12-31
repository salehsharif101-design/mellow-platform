import { useEffect, useState } from 'react'
import { callAdminApi } from './adminApi.js'
import Modal from '../../components/Modal.jsx'

const cell = { padding: '10px 12px', verticalAlign: 'top' }
const muted = { fontSize: 13, color: 'var(--color-text-muted)' }

function formatDate(value) {
  return new Date(value).toLocaleString()
}

function RoleRow({ role, minMatches, onOpen }) {
  const state = role.state === 'sent' ? 'Sent' : role.state === 'draft' ? 'Draft ready' : ''
  return (
    <div className="card" style={{ padding: 14, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 220 }}>
        <p style={{ fontWeight: 600, fontSize: 14 }}>
          {role.companyName}: {role.roleTitle}
        </p>
        <p style={muted}>
          {role.matches} {role.matches === 1 ? 'match' : 'matches'}
          {role.looser > 0 ? ` (${role.looser} by job title and one skill)` : ''}
          {role.state === 'none' && role.matches < minMatches ? ` · ${minMatches} needed to send` : ''}
          {state ? ` · ${state}` : ''}
          {role.roleIsOpen ? '' : ' · role is not open'}
        </p>
      </div>
      <button type="button" className="btn btn-ghost" style={{ padding: '6px 14px', fontSize: 13 }} onClick={onOpen}>
        Open
      </button>
    </div>
  )
}

// "Mellow picks": the roles waiting for picks and every other open role. Open
// one to draft its picks, check them and the email, and approve. Nothing
// reaches the employer before "Approve and send". A role gets one batch, whose
// email can be sent again.
export default function RecommendedTab({ onSessionExpired, onWaitingChange }) {
  const [data, setData] = useState(null)
  // The role that's open, and its details once loaded.
  const [openId, setOpenId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  // The role whose draft is waiting for "yes, send it".
  const [confirming, setConfirming] = useState(null)
  // The role whose email is waiting for "yes, send it again".
  const [resending, setResending] = useState(null)

  // The list, or the open role.
  async function load(roleId = openId) {
    try {
      if (roleId) {
        setDetail(await callAdminApi('recommendation-role', { roleId }))
        // Drafting or approving changes how many roles are waiting.
        onWaitingChange((await callAdminApi('recommendations-waiting')).count)
      } else {
        const list = await callAdminApi('recommendations')
        setData(list)
        onWaitingChange(list.roles.filter((r) => r.waiting).length)
      }
    } catch (err) {
      if (err.status === 401) return onSessionExpired(err.message)
      setError(err.message)
    }
  }

  useEffect(() => {
    load(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function show(roleId) {
    setError('')
    setNotice('')
    setDetail(null)
    setOpenId(roleId)
    // The list is read again on the way back, as the role may have changed.
    if (!roleId) setData(null)
    load(roleId)
  }

  // Every action reloads afterwards, so the list on screen is always the
  // saved draft.
  async function run(action, params, message) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await callAdminApi(action, params)
      if (message) setNotice(message(result))
    } catch (err) {
      if (err.status === 401) return onSessionExpired(err.message)
      setError(err.message)
    }
    await load()
    setBusy(false)
  }

  function approve(role) {
    setConfirming(null)
    run(
      'approve-recommendations',
      { roleId: role.roleId, candidateIds: role.draft.map((c) => c.candidateId) },
      (result) =>
        result.queued
          ? 'Approved. Resend refused the email, so it is saved and will be retried at 01:00 UTC.'
          : `Approved and emailed to ${result.recipient}.`,
    )
  }

  function resend(role) {
    setResending(null)
    run('resend-recommendations', { roleId: role.roleId }, (result) =>
      result.queued
        ? 'Resend refused the email, so it is saved and will be retried at 01:00 UTC.'
        : `Emailed again to ${result.recipient}.`,
    )
  }

  const role = openId ? detail : null
  const waiting = data?.roles.filter((r) => r.waiting) || []
  const others = data?.roles.filter((r) => !r.waiting) || []

  if (openId ? !detail : !data) {
    return (
      <div>
        {openId && (
          <button type="button" className="btn btn-ghost" style={{ marginBottom: 16 }} onClick={() => show(null)}>
            ← All roles
          </button>
        )}
        {error ? <p className="form-error">{error}</p> : <p>Loading…</p>}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
      {error && <p className="form-error">{error}</p>}
      {notice && <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-primary)' }}>{notice}</p>}

      {!openId && (
        <>
          {!data.notifyEmailSet && (
            <p style={muted}>ADMIN_NOTIFY_EMAIL is not set, so no email is sent when a company is waiting for picks.</p>
          )}
          {[
            { heading: `Waiting for picks (${waiting.length})`, roles: waiting, empty: 'No roles are waiting.' },
            { heading: 'All other roles', roles: others, empty: 'No other open roles.' },
          ].map((section) => (
            <div key={section.heading} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h2 style={{ fontSize: 18 }}>{section.heading}</h2>
              {section.roles.length === 0 && <p style={muted}>{section.empty}</p>}
              {section.roles.map((r) => (
                <RoleRow key={r.roleId} role={r} minMatches={data.minMatches} onOpen={() => show(r.roleId)} />
              ))}
            </div>
          ))}
        </>
      )}

      {role && (
        <div>
          <button type="button" className="btn btn-ghost" style={{ marginBottom: 16 }} disabled={busy} onClick={() => show(null)}>
            ← All roles
          </button>
          <h2 style={{ fontSize: 20 }}>
            {role.companyName}: {role.roleTitle}
          </h2>
          <p style={{ ...muted, marginTop: 4 }}>
            Email goes to {role.recipient} · {role.matchesLeft} matches not yet picked
            {role.looserLeft > 0 ? ` (${role.looserLeft} by job title and one skill)` : ''}
            {role.roleIsOpen ? '' : ' · role is not open'}
          </p>

          {role.sent && (
            <div className="card" style={{ padding: 14, marginTop: 12, fontSize: 14 }}>
              Approved {formatDate(role.sent.approvedAt)}: {role.sent.total} sent · {role.sent.waiting} waiting · {role.sent.shortlisted}{' '}
              shortlisted · {role.sent.skipped} skipped
            </div>
          )}
          {role.sent && (
            <button type="button" className="btn btn-ghost" style={{ marginTop: 12 }} disabled={busy} onClick={() => setResending(role)}>
              {busy ? 'Working…' : 'Re-send email'}
            </button>
          )}

          {role.sent ? null : role.draft.length === 0 ? (
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: 16 }}
              disabled={busy || !role.roleIsOpen || role.matchesLeft < role.minMatches}
              onClick={() => run('draft-recommendations', { roleId: role.roleId })}
            >
              {busy ? 'Working…' : 'Draft picks'}
            </button>
          ) : (
            <>
              <div style={{ overflowX: 'auto', marginTop: 16 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--color-border)' }}>
                      {['#', 'Candidate', 'Location', 'Experience', 'Matched skills', 'Match', 'Work video', ''].map((h) => (
                        <th key={h} style={{ padding: '10px 12px', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {role.draft.map((c, i) => (
                      <tr key={c.candidateId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                        <td style={cell}>{i + 1}</td>
                        <td style={cell}>
                          <a href={`/profile/${c.username}`} target="_blank" rel="noreferrer" style={{ fontWeight: 600, color: 'var(--color-primary)' }}>
                            {c.fullName || 'View profile'}
                          </a>
                          <p style={muted}>{c.jobTitle}</p>
                          {!c.available && <p className="form-error">No longer available</p>}
                        </td>
                        <td style={cell}>{c.location || '—'}</td>
                        <td style={cell}>{c.experience || '—'}</td>
                        <td style={cell}>
                          {c.matchedSkills.join(', ')}
                          <p style={muted}>
                            {c.matchedSkills.length} of {role.skillCount}
                            {c.looser ? ' · looser match' : ''}
                          </p>
                        </td>
                        <td style={cell}>{c.score === null ? '—' : `${c.score}%`}</td>
                        <td style={cell}>{c.hasWorkVideo ? 'Yes' : 'No'}</td>
                        <td style={cell}>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ padding: '6px 12px', fontSize: 13 }}
                            disabled={busy}
                            onClick={() => run('remove-recommendation', { roleId: role.roleId, candidateId: c.candidateId })}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h3 style={{ fontSize: 16, marginTop: 24 }}>The email</h3>
              <p style={{ ...muted, marginTop: 4 }}>Subject: {role.email.subject}</p>
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={role.email.html}
                style={{ width: '100%', maxWidth: 560, height: 800, marginTop: 10, border: '1.5px solid var(--color-border)', borderRadius: 8 }}
              />

              <div style={{ marginTop: 16 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !role.roleIsOpen || role.draft.length < role.minMatches}
                  onClick={() => setConfirming(role)}
                >
                  {busy ? 'Working…' : 'Approve and send'}
                </button>
                {role.draft.length < role.minMatches && (
                  <p style={{ ...muted, marginTop: 8 }}>At least {role.minMatches} candidates are needed to send.</p>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {confirming && (
        <Modal title="Approve and send?" onClose={() => setConfirming(null)} width={400}>
          <p style={muted}>
            {confirming.companyName} will see these {confirming.draft.length} candidates, and {confirming.recipient} gets the email.
          </p>
          <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirming(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => approve(confirming)}>
              Approve and send
            </button>
          </div>
        </Modal>
      )}

      {resending && (
        <Modal title="Re-send email?" onClose={() => setResending(null)} width={400}>
          <p style={muted}>
            {resending.recipient} gets the same email again. {resending.sent.waiting} of {resending.sent.total} candidates are still waiting for a
            decision.
            {resending.roleIsOpen && resending.sent.waiting > 0 ? '' : ' Its button will open the dashboard.'}
          </p>
          <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
            <button type="button" className="btn btn-ghost" onClick={() => setResending(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => resend(resending)}>
              Re-send email
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
