import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { callRecommendations } from '../lib/recommendations.js'

const ANCHOR = 'mellow-picks'

// The "Mellow picks" dashboard card. It shows only while there are candidates
// waiting for a decision; otherwise, and if the request fails, nothing shows.
export default function RecommendedCards() {
  const [cards, setCards] = useState([])

  useEffect(() => {
    callRecommendations('cards')
      .then((data) => setCards(data.cards))
      .catch(() => {})
  }, [])

  // The email links to the card, which appears after the page has loaded.
  const hasCards = cards.length > 0
  useEffect(() => {
    if (hasCards && window.location.hash === `#${ANCHOR}`) {
      document.getElementById(ANCHOR)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [hasCards])

  return cards.map((card, index) => (
    <Link
      key={card.roleId}
      id={index === 0 ? ANCHOR : undefined}
      to={`/employer/talent?recommended=${card.roleId}`}
      className="card stat-card-link"
      style={{ padding: 24 }}
    >
      <h3 style={{ fontSize: 16 }}>Mellow picks</h3>
      <p style={{ fontSize: 32, fontWeight: 700, marginTop: 10, color: '#005ef5' }}>{card.waiting.length}</p>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 4 }}>
        {card.roleTitle} {card.waiting.length === 1 ? 'candidate' : 'candidates'} to review
      </p>
    </Link>
  ))
}
