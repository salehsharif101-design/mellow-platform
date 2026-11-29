import { useState } from 'react'
import { iconBox } from '../lib/iconTrim.js'

// Small icon-only share control used everywhere a page link can be shared
// (candidate/company profiles, role pages, employer dashboard/roles list).
// Matches the size and stroke style of the LinkedIn/website icons in
// CompanyLinkIcons so it can sit inline with them.
//
// Uses the native Web Share API where available — on mobile this opens the
// device's own share sheet (WhatsApp, Instagram, LinkedIn, iMessage, etc);
// some desktop browsers support it too. Everywhere else, falls back to
// copying the link to the clipboard with a "Link copied!" confirmation.
export default function ShareButton({ url, label = 'Share', size = 17, bordered = false, tight = false }) {
  const [copied, setCopied] = useState(false)

  async function copyToClipboard() {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Clipboard API unavailable or blocked (older browser, denied permission,
      // non-trusted context) — fall back to the legacy selection-based copy.
      const textarea = document.createElement('textarea')
      textarea.value = url
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      try {
        document.execCommand('copy')
      } finally {
        document.body.removeChild(textarea)
      }
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  async function handleClick(e) {
    e.preventDefault()
    e.stopPropagation()

    if (navigator.share) {
      try {
        await navigator.share({ title: label, url })
      } catch (err) {
        // AbortError just means the user closed the share sheet without
        // picking anything — not a real failure, so no clipboard fallback.
        if (err?.name !== 'AbortError') await copyToClipboard()
      }
      return
    }

    await copyToClipboard()
  }

  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        onClick={handleClick}
        aria-label={label}
        title={label}
        className={bordered ? 'icon-btn' : undefined}
        style={bordered ? undefined : { background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex', lineHeight: 0 }}
      >
        <svg {...iconBox(size, 3, tight)} fill="none" stroke="var(--color-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="15 4 20 9 15 14" />
          <path d="M4 20v-7a4 4 0 0 1 4-4h12" />
        </svg>
      </button>
      {copied && (
        <span
          role="status"
          style={{
            position: 'absolute',
            bottom: '130%',
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'var(--color-text)',
            color: 'var(--color-bg)',
            fontFamily: 'var(--font-body)',
            fontSize: 12,
            fontWeight: 600,
            padding: '4px 9px',
            borderRadius: 6,
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          Link copied!
        </span>
      )}
    </span>
  )
}
