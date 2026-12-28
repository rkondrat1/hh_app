import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getAdminContext } from '@/lib/adminContext'
import AdminActions from './AdminActions'
import AdminLogin from './AdminLogin'

export const metadata: Metadata = {
  title: 'Admin – NYC Happy Hour Finder',
  robots: { index: false, follow: false },
}
export const dynamic = 'force-dynamic'

const STATUSES = ['pending', 'approved', 'rejected'] as const
type Status = (typeof STATUSES)[number]
const DAY_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const PAGE_LIMIT = 300

type DealRow = {
  id: number | string
  establishment_id: number | string
  deal_type: string | null
  deal_start_time: string | null
  deal_end_time: string | null
  deal_day_of_week: string
  photo_url: string | null
  submitted_by: string | null
  establishments: Est | Est[] | null
}
type Est = {
  name: string | null
  address: string | null
  neighborhood: string | null
  borough: string | null
  website: string | null
}

function fmtTime(t: string | null) {
  if (!t) return null
  const [h, m] = t.split(':').map(Number)
  if (Number.isNaN(h)) return t
  return `${((h + 11) % 12) + 1}:${String(m ?? 0).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { supabase, user, isAdmin } = await getAdminContext()

  // Signed out: show a login box. Signed in but not an admin: pretend the page doesn't exist.
  if (!user) {
    return (
      <div style={{ position: 'fixed', inset: 0, overflow: 'auto', background: '#f5f5f5' }}>
        <AdminLogin />
      </div>
    )
  }
  if (!isAdmin) notFound()

  const raw = (await searchParams).status
  const status: Status = STATUSES.includes(raw as Status) ? (raw as Status) : 'pending'

  const [counts, listing] = await Promise.all([
    Promise.all(
      STATUSES.map(s =>
        supabase.from('deals').select('id', { count: 'exact', head: true }).eq('status', s)
          .then(r => [s, r.count ?? 0] as const)
      )
    ),
    supabase
      .from('deals')
      .select('id, establishment_id, deal_type, deal_start_time, deal_end_time, deal_day_of_week, photo_url, submitted_by, establishments(name, address, neighborhood, borough, website)')
      .eq('status', status)
      .order('id', { ascending: false })
      .limit(PAGE_LIMIT),
  ])
  const countOf = Object.fromEntries(counts) as Record<Status, number>
  const rows = (listing.data ?? []) as unknown as DealRow[]

  // One card per submission: rows from the same submit (same place, photo,
  // type and times, one row per day) are merged, so they're reviewed together.
  const groups = new Map<string, { rows: DealRow[]; est: Est | null }>()
  for (const d of rows) {
    const key = [d.establishment_id, d.submitted_by, d.photo_url, d.deal_type, d.deal_start_time, d.deal_end_time].join('|')
    const est = Array.isArray(d.establishments) ? d.establishments[0] ?? null : d.establishments
    const g = groups.get(key) ?? { rows: [], est }
    g.rows.push(d)
    groups.set(key, g)
  }

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'auto', background: '#f5f5f5', color: '#111' }}>
      <div style={{ maxWidth: 860, margin: '0 auto', padding: '24px 16px 64px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <h1 style={{ margin: 0, fontSize: 22 }}>Review submissions</h1>
          <Link href="/" style={{ fontSize: 14, color: '#555' }}>← Back to map</Link>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
          {STATUSES.map(s => (
            <Link
              key={s}
              href={`/admin?status=${s}`}
              style={{
                padding: '8px 16px', borderRadius: 999, fontSize: 14, fontWeight: 600, textDecoration: 'none',
                background: s === status ? '#111' : '#fff', color: s === status ? '#fff' : '#111',
                border: '1.5px solid #ddd',
              }}
            >
              {s[0].toUpperCase() + s.slice(1)} ({countOf[s]})
            </Link>
          ))}
        </div>

        {listing.error && (
          <p style={{ color: '#b3261e' }}>Could not load deals: {listing.error.message}</p>
        )}
        {!listing.error && groups.size === 0 && (
          <p style={{ color: '#777' }}>Nothing {status} right now.</p>
        )}

        <div style={{ display: 'grid', gap: 14 }}>
          {[...groups.entries()].map(([key, g]) => {
            const first = g.rows[0]
            const days = g.rows
              .map(r => r.deal_day_of_week)
              .sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b))
            const start = fmtTime(first.deal_start_time)
            const end = fmtTime(first.deal_end_time)
            const hasPhoto = !!first.photo_url && /^https?:\/\//.test(first.photo_url)
            const website = g.est?.website && /^https?:\/\//.test(g.est.website) ? g.est.website : null

            return (
              <div key={key} style={{ display: 'flex', gap: 16, background: '#fff', borderRadius: 14, padding: 16, boxShadow: '0 1px 6px rgba(0,0,0,0.06)', flexWrap: 'wrap' }}>
                {hasPhoto && (
                  <a href={first.photo_url!} target="_blank" rel="noopener noreferrer" style={{ flex: '0 0 200px' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={first.photo_url!} alt="Submitted photo" style={{ width: 200, height: 200, objectFit: 'cover', borderRadius: 10, display: 'block' }} />
                  </a>
                )}
                <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                  <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>{g.est?.name || '(no name)'}</h2>
                  <p style={{ margin: '0 0 2px', fontSize: 14, color: '#444' }}>{g.est?.address || '(no address)'}</p>
                  <p style={{ margin: '0 0 10px', fontSize: 13, color: '#888' }}>
                    {[g.est?.neighborhood, g.est?.borough].filter(Boolean).join(' · ') || 'No neighborhood / borough'}
                  </p>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                    {days.map(d => (
                      <span key={d} style={{ background: '#111', color: '#fff', borderRadius: 999, padding: '3px 10px', fontSize: 12 }}>{d.slice(0, 3)}</span>
                    ))}
                  </div>
                  <p style={{ margin: '0 0 4px', fontSize: 14 }}>
                    <strong>{first.deal_type || 'Deal type not set'}</strong>
                    {' · '}
                    {start || end ? `${start ?? '?'} – ${end ?? '?'}` : 'All day / times not set'}
                  </p>
                  {website && (
                    <p style={{ margin: '0 0 4px', fontSize: 13 }}>
                      <a href={website} target="_blank" rel="noopener noreferrer" style={{ color: '#1a56db' }}>{website}</a>
                    </p>
                  )}
                  <p style={{ margin: '0 0 12px', fontSize: 12, color: '#aaa' }}>
                    Submitted by {first.submitted_by ? first.submitted_by.slice(0, 8) : 'unknown'}
                  </p>

                  <AdminActions ids={g.rows.map(r => r.id)} status={status} />
                </div>
              </div>
            )
          })}
        </div>

        {rows.length === PAGE_LIMIT && (
          <p style={{ color: '#888', fontSize: 13, marginTop: 16 }}>Showing the newest {PAGE_LIMIT}. Review some to see more.</p>
        )}
      </div>
    </div>
  )
}
