export default function LiveCandidatesTable({ data }) {
  const candidates = data.candidates || []

  return (
    <div>
      <div className="card" style={{ padding: 20, maxWidth: 220, marginBottom: 24 }}>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Total live candidates</p>
        <p style={{ fontSize: 30, fontWeight: 700, marginTop: 6 }}>{data.total ?? 0}</p>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--color-border)' }}>
              {['Name', 'Email', 'Location', 'Went live'].map((h) => (
                <th key={h} style={{ padding: '10px 12px', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {candidates.map((c) => (
              <tr key={c.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                <td style={{ padding: '10px 12px', fontWeight: 600 }}>{c.fullName || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{c.email || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{c.location || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{c.wentLiveAt ? new Date(c.wentLiveAt).toLocaleDateString() : 'Not recorded'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {candidates.length === 0 && <p style={{ padding: 16, color: 'var(--color-text-muted)', fontSize: 14 }}>No live candidates yet.</p>}
      </div>
    </div>
  )
}
