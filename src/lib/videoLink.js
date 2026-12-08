// Recognises YouTube and Vimeo links, which can be used in place of an uploaded
// video: the company video (employer_profiles.intro_video_url) and candidates'
// work videos (candidate_videos.video_url). Returns null for anything else,
// including our own storage URLs.
//
// `url` is the link to store; `embedUrl` is built only from the video's id, so
// nothing else from the pasted text ever reaches the iframe.
export const INVALID_VIDEO_LINK = 'Please paste a valid YouTube or Vimeo link.'

const YOUTUBE_HOSTS = ['youtube.com', 'm.youtube.com', 'youtube-nocookie.com']
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/

export function parseVideoLink(value) {
  const text = (value || '').trim()
  if (!text || /\s/.test(text)) return null

  let link
  try {
    link = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
  } catch {
    return null
  }
  if (link.protocol !== 'https:' && link.protocol !== 'http:') return null
  link.protocol = 'https:'

  const host = link.hostname.toLowerCase().replace(/^www\./, '')
  const parts = link.pathname.split('/').filter(Boolean)

  if (host === 'youtu.be') return youtube(link, parts[0])
  if (YOUTUBE_HOSTS.includes(host)) {
    if (parts[0] === 'watch') return youtube(link, link.searchParams.get('v'))
    if (['shorts', 'embed', 'live'].includes(parts[0])) return youtube(link, parts[1], parts[0] === 'shorts')
    return null
  }
  if (host === 'vimeo.com') {
    // vimeo.com/123, vimeo.com/123/abc (unlisted), and the channel, group and
    // showcase forms, which all end in the video's number.
    const unlisted = /^\d+$/.test(parts[0] || '') && /^[a-f0-9]+$/i.test(parts[1] || '')
    if (unlisted) return vimeo(link, parts[0], parts[1])
    const prefixed = parts.length === 1 || ['channels', 'groups', 'album', 'showcase'].includes(parts[0])
    return prefixed ? vimeo(link, parts[parts.length - 1]) : null
  }
  if (host === 'player.vimeo.com' && parts[0] === 'video') {
    return vimeo(link, parts[1], link.searchParams.get('h'))
  }
  return null
}

function youtube(link, id, portrait = false) {
  if (!id || !YOUTUBE_ID.test(id)) return null
  return { url: link.href, embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0&playsinline=1`, portrait }
}

function vimeo(link, id, hash) {
  if (!id || !/^\d+$/.test(id)) return null
  const key = hash && /^[a-f0-9]+$/i.test(hash) ? `&h=${hash}` : ''
  return { url: link.href, embedUrl: `https://player.vimeo.com/video/${id}?dnt=1${key}`, portrait: false }
}
