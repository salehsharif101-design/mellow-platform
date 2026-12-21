import { useEffect, useRef, useState } from 'react'
import { pauseOtherVideos, isTouchDevice } from '../lib/videoPlayback.js'
import { parseVideoLink } from '../lib/videoLink.js'
import Modal from './Modal.jsx'

// A YouTube or Vimeo link (company and work videos can be one) is embedded;
// anything else is an uploaded video file.
export default function VideoPlayCard(props) {
  const link = parseVideoLink(props.url)
  return link ? <EmbeddedVideoCard link={link} {...props} /> : <UploadedVideoCard {...props} />
}

// YouTube and Vimeo choose their controls from the size of their own player:
// below roughly this width YouTube drops its fullscreen button and Vimeo
// folds its buttons away. No iframe attribute changes that, so a linked video
// narrower than this gets an "Expand" button that opens it larger in a pop-up.
const EXPAND_BELOW_PX = 300

function EmbedFrame({ src, eager = false }) {
  return (
    <iframe
      src={src}
      title="Linked video"
      loading={eager ? 'eager' : 'lazy'}
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      style={{ width: '100%', height: '100%', display: 'block', border: 0 }}
    />
  )
}

// Same box as an uploaded video. The player's own size can't be read, so it is
// 16:9 except for YouTube Shorts shown with format="auto".
function EmbeddedVideoCard({ link, style, format = 'vertical' }) {
  const isPortrait = format === 'auto' && link.portrait
  const boxRef = useRef(null)
  const [narrow, setNarrow] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const box = boxRef.current
    if (!box || typeof ResizeObserver === 'undefined') return undefined
    const check = () => setNarrow(box.clientWidth > 0 && box.clientWidth < EXPAND_BELOW_PX)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  return (
    <>
      <div
        ref={boxRef}
        style={{
          position: 'relative',
          borderRadius: 10,
          overflow: 'hidden',
          background: '#000',
          aspectRatio: isPortrait ? '9 / 16' : '16 / 9',
          width: '100%',
          maxWidth: isPortrait ? 400 : 640,
          margin: '0 auto',
          ...style,
        }}
      >
        {/* Not rendered while the pop-up is open, so it can't keep playing under it. */}
        {!expanded && <EmbedFrame src={link.embedUrl} />}
      </div>
      {narrow && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-label="Expand video"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            marginTop: 6,
            padding: 0,
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--color-primary)',
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
          </svg>
          Expand video
        </button>
      )}
      {expanded && (
        <Modal title="Video" onClose={() => setExpanded(false)} width={720}>
          <div
            style={{
              position: 'relative',
              borderRadius: 10,
              overflow: 'hidden',
              background: '#000',
              aspectRatio: isPortrait ? '9 / 16' : '16 / 9',
              width: '100%',
              maxWidth: isPortrait ? 360 : 'none',
              margin: '0 auto',
            }}
          >
            {/* Opened by a tap, so it may start playing straight away. */}
            <EmbedFrame src={`${link.embedUrl}&autoplay=1`} eager />
          </div>
        </Modal>
      )}
    </>
  )
}

function UploadedVideoCard({
  url,
  style,
  format = 'vertical',
  objectFit = 'contain',
  width,
  height,
  keepPlayingOffscreen = false,
}) {
  const videoRef = useRef(null)
  const containerRef = useRef(null)
  // True from the first play until the source is unloaded. Deliberately not
  // reset on pause: browsers pause the video themselves while the user drags
  // the progress bar and resume on release, and taking the native controls
  // away during that pause leaves the video stuck paused.
  const [started, setStarted] = useState(false)
  const [naturalSize, setNaturalSize] = useState(null)
  const [touch] = useState(isTouchDevice)
  // Only cards near the viewport get a src, so scrolling a long feed never
  // makes the browser fetch every video at once.
  const [nearViewport, setNearViewport] = useState(false)

  // iOS Safari (and every browser on iOS) ignores preload, so a video with no
  // src fragment stays a black box until played. Starting the media fragment
  // at 0.001s makes iOS seek to, and show, the first frame. Only cards near
  // the viewport have a src at all (see nearViewport), so this loads
  // metadata for a handful of cards, never the whole feed.
  const videoSrc = nearViewport && url ? (url.includes('#') ? url : `${url}#t=0.001`) : undefined

  const auto = format === 'auto'
  const horizontal = format === 'horizontal'

  function handleLoadedMetadata() {
    if (!auto) return
    const v = videoRef.current
    if (v?.videoWidth && v?.videoHeight) {
      setNaturalSize({ width: v.videoWidth, height: v.videoHeight })
    }
  }

  // Observes the video's wrapper (not the video, which has no src while off
  // screen). Leaving the 200px margin pauses the video and drops its src to
  // free memory; coming back re-attaches it. With keepPlayingOffscreen (a
  // profile page) the src is still attached lazily but never taken away, so
  // playback carries on while the user scrolls.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return undefined
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true)
      return undefined
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setNearViewport(true)
          return
        }
        if (keepPlayingOffscreen) return
        const v = videoRef.current
        if (v) {
          v.pause()
          v.removeAttribute('src')
          v.load()
        }
        setStarted(false)
        setNearViewport(false)
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [keepPlayingOffscreen])

  function handlePlayClick(e) {
    // Keep the tap from also reaching the native <video> underneath.
    e.stopPropagation()
    const p = videoRef.current?.play()
    if (p && typeof p.catch === 'function') p.catch(() => {})
  }

  // "auto" reads the video's own dimensions once metadata loads and sizes
  // the container to match, rather than assuming an orientation — used for
  // intro videos, which candidates can record either way. Until metadata is
  // available it falls back to the portrait box the intro video used
  // before, so there's no layout jump on the common case.
  //
  // On touch devices metadata can arrive late (iOS ignores preload), so the
  // box would start as that portrait default then snap to the real shape.
  // The stored `width` / `height` props (saved at upload) size it correctly
  // up front instead; they're ignored on desktop, where metadata loads
  // before the user does anything.
  const storedSize = touch && width > 0 && height > 0 ? { width, height } : null
  const knownSize = naturalSize || storedSize
  const isPortrait = auto ? (knownSize ? knownSize.height > knownSize.width : true) : !horizontal
  const aspectRatio = auto && knownSize ? `${knownSize.width} / ${knownSize.height}` : isPortrait ? '9 / 16' : '16 / 9'

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        borderRadius: 10,
        overflow: 'hidden',
        background: '#000',
        aspectRatio,
        width: '100%',
        maxWidth: isPortrait ? 400 : 640,
        margin: '0 auto',
        ...style,
      }}
    >
      <video
        ref={videoRef}
        src={videoSrc}
        preload="metadata"
        controls={started}
        controlsList="nodownload"
        playsInline
        webkit-playsinline="true"
        onLoadedMetadata={handleLoadedMetadata}
        onPlay={(e) => {
          setStarted(true)
          pauseOtherVideos(e.currentTarget)
        }}
        // Fires when the source is removed or replaced: back to the play button.
        onEmptied={() => setStarted(false)}
        style={{ width: '100%', height: '100%', display: 'block', objectFit, background: '#000' }}
      />
      {!started && (
        <button
          type="button"
          onClick={handlePlayClick}
          aria-label="Play video"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0,0,0,0.15)',
            border: 'none',
            cursor: 'pointer',
          }}
        >
          <span
            style={{
              width: 48,
              height: 48,
              borderRadius: '50%',
              background: 'rgba(255,255,255,0.92)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 18,
              color: 'var(--color-primary)',
            }}
          >
            ▶
          </span>
        </button>
      )}
    </div>
  )
}
