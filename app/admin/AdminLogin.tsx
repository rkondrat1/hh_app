'use client'

import { useRouter } from 'next/navigation'
import AuthForm from '../components/AuthForm'

export default function AdminLogin() {
  const router = useRouter()
  return (
    <div style={{ maxWidth: 360, margin: '80px auto', padding: 24, background: '#fff', borderRadius: 16, boxShadow: '0 4px 24px rgba(0,0,0,0.08)' }}>
      <p style={{ margin: '0 0 12px', fontSize: 13, color: '#888' }}>Admin area</p>
      <AuthForm mode="login" onSuccess={() => router.refresh()} />
    </div>
  )
}
