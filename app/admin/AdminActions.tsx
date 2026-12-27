'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

const BUTTONS: Record<string, { label: string; to: string; bg: string; color: string }[]> = {
  pending:  [
    { label: 'Approve', to: 'approved', bg: '#1f7a3f', color: '#fff' },
    { label: 'Reject',  to: 'rejected', bg: '#b3261e', color: '#fff' },
  ],
  approved: [{ label: 'Unpublish', to: 'pending',  bg: '#eee', color: '#111' }],
  rejected: [
    { label: 'Approve',         to: 'approved', bg: '#1f7a3f', color: '#fff' },
    { label: 'Back to pending', to: 'pending',  bg: '#eee',    color: '#111' },
  ],
}

export default function AdminActions({ ids, status }: { ids: (number | string)[]; status: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function move(to: string) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, status: to }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || 'Something went wrong')
        return
      }
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {(BUTTONS[status] || []).map(b => (
          <button
            key={b.to}
            disabled={busy}
            onClick={() => move(b.to)}
            style={{
              padding: '8px 16px', borderRadius: 8, border: 'none', fontWeight: 600,
              fontSize: 14, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
              background: b.bg, color: b.color,
            }}
          >
            {b.label}
          </button>
        ))}
      </div>
      {error && <p style={{ color: '#b3261e', fontSize: 12, margin: '6px 0 0' }}>{error}</p>}
    </div>
  )
}
