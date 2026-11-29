export default function LiveEmployersTable({ data }) {
  const employers = data.employers || []

  return (
    <div>
      <div className="card" style={{ padding: 20, maxWidth: 220, marginBottom: 24 }}>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Total live employers</p>
        <p style={{ fontSize: 30, fontWeight: 700, marginTop: 6 }}>{data.total ?? 0}</p>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--color-border)' }}>
              {['Company', 'Email', 'Active roles', 'Signed up'].map((h) => (
                <th key={h} style={{ padding: '10px 12px', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {employers.map((e) => (
              <tr key={e.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                <td style={{ padding: '10px 12px', fontWeight: 600 }}>{e.companyName || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{e.email || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{e.activeRoles}</td>
                <td style={{ padding: '10px 12px' }}>{e.signedUpAt ? new Date(e.signedUpAt).toLocaleDateString() : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {employers.length === 0 && <p style={{ padding: 16, color: 'var(--color-text-muted)', fontSize: 14 }}>No live employers yet.</p>}
      </div>
    </div>
  )
}
