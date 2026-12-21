import { useLayoutEffect, useRef, useState } from 'react'
import { pauseOtherVideos } from '../lib/videoPlayback.js'

// An applicant's profile video, played inside their card on the applicants
// list. Unlike VideoPlayCard (which starts fetching as soon as it nears the
// screen) nothing is requested until this mounts, which happens when the
// employer taps "Watch video", so a long list of applicants stays light.
//
// The source is attached and play() called in the same layout effect as that
// tap's render, which still counts as the tap itself: mobile browsers refuse
// playback that starts any later. The native controls stay on, so if a browser
// does refuse, one tap on play starts it. `width` / `height` are the video's
// saved size (so a portrait phone recording gets a portrait box up front);
// the box is corrected from the file itself once it loads.
export default function ApplicantVideoPlayer({ url, width, height, onPlay }) {
  const videoRef = useRef(null)
  const [naturalSize, setNaturalSize] = useState(null)
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const v = videoRef.current
    if (!v || !url) return undefined
    v.src = url
    const started = v.play()
    if (started && typeof started.catch === 'function') started.catch(() => {})
    // Closing the player (or leaving the page) stops the download as well.
    return () => {
      v.pause()
      v.removeAttribute('src')
      v.load()
    }
  }, [url])

  const known = naturalSize || (width > 0 && height > 0 ? { width, height } : null)
  const portrait = known ? known.height > known.width : true

  return (
    <div
      style={{
        position: 'relative',
        borderRadius: 10,
        overflow: 'hidden',
        background: '#000',
        aspectRatio: known ? `${known.width} / ${known.height}` : '9 / 16',
        width: '100%',
        maxWidth: portrait ? 320 : 480,
      }}
    >
      <video
        ref={videoRef}
        controls
        controlsList="nodownload"
        playsInline
        webkit-playsinline="true"
        preload="none"
        onLoadedMetadata={(e) => {
          const { videoWidth, videoHeight } = e.currentTarget
          if (videoWidth && videoHeight) setNaturalSize({ width: videoWidth, height: videoHeight })
        }}
        onPlay={(e) => {
          pauseOtherVideos(e.currentTarget)
          if (onPlay) onPlay()
        }}
        onError={() => setFailed(true)}
        style={{ width: '100%', height: '100%', display: 'block', objectFit: 'contain', background: '#000' }}
      />
      {failed && (
        <p
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            textAlign: 'center',
            fontSize: 13,
            color: '#fff',
            background: 'rgba(0,0,0,0.7)',
          }}
        >
          This video couldn't be played.
        </p>
      )}
    </div>
  )
}
