import { useEffect, useState } from 'react'
import { supabase } from './supabase.js'

// The employer's calls to /api/recommendations ("Mellow picks").
export async function callRecommendations(action, params = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession()

  const res = await fetch('/api/recommendations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify({ action, ...params }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Request failed')
  return data
}

// The dashboard's "Mellow picks" cards. Nothing shows if the request fails.
export function useRecommendationCards() {
  const [cards, setCards] = useState([])

  useEffect(() => {
    callRecommendations('cards')
      .then((data) => setCards(data.cards))
      .catch(() => {})
  }, [])

  return cards
}
