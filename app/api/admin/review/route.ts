import { NextResponse } from 'next/server'
import { getAdminContext } from '@/lib/adminContext'

const STATUSES = ['pending', 'approved', 'rejected']

// Approve / reject / move deals between statuses. Admins only. The update runs
// as the signed-in admin, so the database's own policies are a second lock.
export async function POST(request: Request) {
  if (Number(request.headers.get('content-length') ?? 0) > 10_000) {
    return NextResponse.json({ error: 'Request too large' }, { status: 413 })
  }

  const { supabase, user, isAdmin } = await getAdminContext()
  if (!user) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })
  if (!isAdmin) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: { ids?: unknown; status?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const status = body.status
  const ids = body.ids
  if (typeof status !== 'string' || !STATUSES.includes(status)) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
  }
  if (
    !Array.isArray(ids) || ids.length === 0 || ids.length > 100 ||
    !ids.every(i => (typeof i === 'number' && Number.isFinite(i)) || (typeof i === 'string' && i.length > 0 && i.length <= 64))
  ) {
    return NextResponse.json({ error: 'Invalid ids' }, { status: 400 })
  }

  const { data, error } = await supabase.from('deals').update({ status }).in('id', ids).select('id')
  if (error) {
    console.error('admin review failed:', error)
    return NextResponse.json({ error: 'Could not update' }, { status: 500 })
  }
  if (!data || data.length === 0) {
    return NextResponse.json({ error: 'Nothing was updated' }, { status: 404 })
  }

  return NextResponse.json({ ok: true, updated: data.length })
}
