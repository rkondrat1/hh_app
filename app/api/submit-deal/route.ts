import { NextResponse } from 'next/server'
import { guard } from '@/lib/apiGuard'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const BOROUGHS = ['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island']
const DEAL_TYPES = ['Food', 'Drinks', 'Food & Drinks']
const TIME_RE = /^([01]\d|2[0-3]):(00|30)$/

// A normal user can have at most this many deal rows (one per day of the week)
// waiting for review at once. Stops one account from flooding the admin queue.
// Admins are exempt.
const MAX_PENDING_ROWS = 30

const str = (v: unknown, max: number) =>
  typeof v === 'string' ? v.trim().slice(0, max) : ''

const bad = (message: string) => NextResponse.json({ error: message }, { status: 400 })

// Replaces the old browser-side inserts. Everything is validated here and the
// rows are inserted as the signed-in user with status 'pending' (RLS enforces
// that too), so nothing goes public until it's approved.
export async function POST(request: Request) {
  const g = await guard(request, 'submit', 20_000)
  if ('error' in g) return g.error
  const { supabase, user } = g

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return bad('Invalid request')
  }

  const { data: adminFlag } = await supabase.rpc('is_admin')
  if (adminFlag !== true) {
    const { count } = await supabase
      .from('deals')
      .select('id', { count: 'exact', head: true })
      .eq('submitted_by', user.id)
      .eq('status', 'pending')
    if ((count ?? 0) >= MAX_PENDING_ROWS) {
      return NextResponse.json(
        { error: 'You already have several submissions waiting for review. Please wait until they are reviewed before adding more.' },
        { status: 429 }
      )
    }
  }

  const name = str(body.name, 120)
  if (!name) return bad('Please enter the establishment name.')

  const address = str(body.address, 250)
  const neighborhood = str(body.neighborhood, 80) || null
  const borough = str(body.borough, 20)
  if (borough && !BOROUGHS.includes(borough)) return bad('Invalid borough.')

  const lat = typeof body.lat === 'number' ? body.lat : NaN
  const lng = typeof body.lng === 'number' ? body.lng : NaN
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return bad('Please pick an address from the suggestions so we can place it on the map.')
  }

  let website: string | null = null
  const rawWebsite = str(body.website, 300)
  if (rawWebsite) {
    try {
      const u = new URL(/^https?:\/\//i.test(rawWebsite) ? rawWebsite : `https://${rawWebsite}`)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error()
      website = u.toString()
    } catch {
      return bad('That website address doesn\'t look right.')
    }
  }

  const days = Array.isArray(body.days) ? [...new Set(body.days)] : []
  if (days.length === 0 || days.length > 7 || !days.every(d => typeof d === 'string' && DAYS.includes(d))) {
    return bad('Please select at least one day.')
  }

  const dealType = body.deal_type == null || body.deal_type === '' ? null : body.deal_type
  if (dealType !== null && !(typeof dealType === 'string' && DEAL_TYPES.includes(dealType))) {
    return bad('Invalid deal type.')
  }

  const startTime = body.deal_start_time == null || body.deal_start_time === '' ? null : body.deal_start_time
  const endTime = body.deal_end_time == null || body.deal_end_time === '' ? null : body.deal_end_time
  for (const t of [startTime, endTime]) {
    if (t !== null && !(typeof t === 'string' && TIME_RE.test(t))) return bad('Invalid time.')
  }

  // The photo must be one this user uploaded to our own bucket — no
  // hot-linking arbitrary URLs, and no pointing at someone else's photo.
  let photoUrl: string | null = null
  if (body.photo_url) {
    const prefix = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/deal-photos/${user.id}/`
    if (typeof body.photo_url !== 'string' || !body.photo_url.startsWith(prefix) || body.photo_url.length > 300) {
      return bad('Invalid photo.')
    }
    photoUrl = body.photo_url
  }

  // Reuse the establishment if this exact place already exists.
  const { data: existing, error: lookupError } = await supabase
    .from('establishments')
    .select('id')
    .eq('name', name)
    .eq('address', address)
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('establishment lookup failed:', lookupError)
    return NextResponse.json({ error: 'Could not save right now.' }, { status: 500 })
  }

  let establishmentId: number
  if (existing) {
    establishmentId = existing.id
  } else {
    const { data: created, error } = await supabase
      .from('establishments')
      .insert({ name, address, website, neighborhood, borough: borough || null, lat, lng, submitted_by: user.id })
      .select('id')
      .single()

    if (error || !created) {
      console.error('establishment insert failed:', error)
      return NextResponse.json({ error: 'Could not save right now.' }, { status: 500 })
    }
    establishmentId = created.id
  }

  const rows = days.map(day => ({
    establishment_id: establishmentId,
    deal_type: dealType,
    deal_start_time: startTime,
    deal_end_time: endTime,
    deal_day_of_week: day,
    photo_url: photoUrl,
    status: 'pending',
    submitted_by: user.id,
  }))

  const { error: dealError } = await supabase.from('deals').insert(rows)
  if (dealError) {
    console.error('deal insert failed:', dealError)
    return NextResponse.json({ error: 'Could not save right now.' }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
