import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext.jsx'
import PageLoading from './PageLoading.jsx'
import { picksReturnPath } from '../lib/picksReturn.js'

export default function ProtectedRoute({ children, requireUserType }) {
  const { session, userType, loading, profileLoading } = useAuth()
  const location = useLocation()

  if (loading) return <PageLoading />
  if (!session) {
    const next = picksReturnPath(location.pathname + location.search)
    return <Navigate to={next ? `/login?type=employer&next=${encodeURIComponent(next)}` : '/login'} replace />
  }
  if (requireUserType) {
    // userType hasn't resolved yet — wait rather than treating "don't know
    // yet" the same as "wrong type," which let a still-loading employer
    // briefly fall through into a candidate-only route (or vice versa).
    if (profileLoading) return <PageLoading />
    if (userType !== requireUserType) return <Navigate to="/" replace />
  }

  return children
}
