const ACCOUNT_TYPE_LABELS = { candidate: 'Candidate', employer: 'Employer' }
const DELETED_BY_LABELS = { self: 'Account holder', admin: 'Admin' }

export default function DeletedAccountsTable({ data }) {
  const accounts = data.accounts || []

  return (
    <div>
      <div className="card" style={{ padding: 20, maxWidth: 220, marginBottom: 24 }}>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Total deleted accounts</p>
        <p style={{ fontSize: 30, fontWeight: 700, marginTop: 6 }}>{data.total ?? 0}</p>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--color-border)' }}>
              {['Email', 'Name', 'Account type', 'Deleted', 'Deleted by'].map((h) => (
                <th key={h} style={{ padding: '10px 12px', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {accounts.map((a) => (
              <tr key={a.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                <td style={{ padding: '10px 12px', fontWeight: 600 }}>{a.email || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{a.name || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{ACCOUNT_TYPE_LABELS[a.accountType] || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{a.deletedAt ? new Date(a.deletedAt).toLocaleDateString() : '—'}</td>
                <td style={{ padding: '10px 12px', color: 'var(--color-text-muted)' }}>{DELETED_BY_LABELS[a.deletedBy] || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {accounts.length === 0 && <p style={{ padding: 16, color: 'var(--color-text-muted)', fontSize: 14 }}>No deletions recorded yet.</p>}
      </div>

      <p style={{ marginTop: 16, fontSize: 13, color: 'var(--color-text-muted)' }}>
        Accounts deleted before this log was added are not listed.
      </p>
    </div>
  )
}
