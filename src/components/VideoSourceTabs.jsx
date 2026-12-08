const OPTIONS = [
  ['upload', 'Upload video'],
  ['link', 'Add video link'],
]

// "Upload video" / "Add video link" switch, shared by the company video and
// candidates' work videos.
export default function VideoSourceTabs({ mode, onChange, disabled }) {
  return (
    <div className="view-toggle" style={{ alignSelf: 'flex-start' }}>
      {OPTIONS.map(([value, label]) => (
        <button
          key={value}
          type="button"
          className={`view-toggle-btn${mode === value ? ' active' : ''}`}
          onClick={() => onChange(value)}
          disabled={disabled}
          aria-pressed={mode === value}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
