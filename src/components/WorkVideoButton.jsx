import { useEffect, useState } from 'react'
import Modal from './Modal.jsx'
import VideoPlayCard from './VideoPlayCard.jsx'
import ApplicantVideoPlayer from './ApplicantVideoPlayer.jsx'
import { parseVideoLink } from '../lib/videoLink.js'
import { pauseOtherVideos } from '../lib/videoPlayback.js'

// The small play icon on an employer's candidate cards, for candidates with
// work videos. It opens them in a pop-up, newest first (the same order as the
// candidate's profile). Nothing is requested until the icon is clicked.
//
// Deliberately separate from the profile video: playing a work video doesn't
// mark an applicant as viewed.
//
// onOpen, onClose and closeOnEscape are for a page that has to stand still
// while the pop-up is open (the quick screen). onClose also runs if the button
// is removed while open.
export default function WorkVideoButton({ videos, candidateName, onOpen, onClose, closeOnEscape = false }) {
  const [openId, setOpenId] = useState(null)
  const isOpen = Boolean(videos?.some((v) => v.id === openId))

  useEffect(() => {
    if (!isOpen) return undefined
    return () => onClose?.()
    // Keyed on opening and closing only: a new onClose from a re-render
    // mustn't count as closing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || !closeOnEscape) return undefined
    function onKeyDown(e) {
      if (e.key !== 'Escape') return
      // Capture phase, and stopped here, so the page's own Escape never runs.
      e.stopPropagation()
      setOpenId(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [isOpen, closeOnEscape])

  if (!videos?.length) return null

  const newestFirst = [...videos].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  const current = newestFirst.find((v) => v.id === openId)

  function open() {
    // Before anything is paused, so the page can see what was playing.
    onOpen?.()
    // A linked video plays in an iframe, which can't pause the page's own
    // videos from its play event, so they're paused here.
    pauseOtherVideos(null)
    setOpenId(newestFirst[0].id)
  }

  return (
    <>
      <button
        type="button"
        className="work-video-btn"
        onClick={open}
        aria-label="Work video"
        title="Work video"
      >
        <span>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
      </button>

      {current && (
        <Modal title={candidateName} onClose={() => setOpenId(null)} width={536}>
          {/* Keyed by video, so switching removes the previous player. */}
          <div className="work-video-stage" key={current.id}>
            {parseVideoLink(current.video_url) ? (
              <VideoPlayCard url={current.video_url} format="horizontal" autoPlay />
            ) : (
              // The videos' sizes aren't saved: start with a wide box, which
              // is corrected from the file once it loads.
              <ApplicantVideoPlayer url={current.video_url} width={16} height={9} />
            )}
          </div>

          {newestFirst.length > 1 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
              {newestFirst.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className="tag"
                  onClick={() => setOpenId(v.id)}
                  aria-pressed={v.id === current.id}
                  style={{
                    border: 'none',
                    cursor: 'pointer',
                    maxWidth: '100%',
                    textAlign: 'left',
                    overflowWrap: 'anywhere',
                    background: v.id === current.id ? 'var(--color-primary)' : 'var(--color-bg-soft)',
                    color: v.id === current.id ? '#fff' : 'var(--color-primary)',
                  }}
                >
                  {v.label}
                </button>
              ))}
            </div>
          )}

          {newestFirst.length === 1 && (
            <p style={{ marginTop: 12, fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>{current.label}</p>
          )}
          {current.description && (
            <p style={{ marginTop: 6, fontSize: 12, color: 'var(--color-text-muted)', overflowWrap: 'anywhere' }}>
              {current.description}
            </p>
          )}
        </Modal>
      )}
    </>
  )
}
