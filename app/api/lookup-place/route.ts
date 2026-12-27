import { NextResponse } from 'next/server'
import { guard } from '@/lib/apiGuard'

// Rough bounding box around the five boroughs.
const NYC = { south: 40.49, west: -74.27, north: 40.92, east: -73.68 }
// If the photo has GPS, only accept a match within ~1.7 km of where it was taken.
const NEAR_DEG = 0.015

type Box = { south: number; west: number; north: number; east: number }
type Found = { address: string; lat: number; lng: number; placeName: string }

const inBox = (b: Box, lat: number, lng: number) =>
  lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east

// Finds the first Google Places match for a restaurant name inside `box`.
// Primary: Places API (New) text search. Fallback: the Geocoding API (which
// this server key already has) in case Places (New) isn't enabled on the key.
async function findPlace(name: string, box: Box): Promise<Found | null> {
  const key = process.env.GOOGLE_GEOCODING_KEY

  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key!,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.location',
    },
    body: JSON.stringify({
      textQuery: name,
      pageSize: 1,
      locationRestriction: {
        rectangle: {
          low: { latitude: box.south, longitude: box.west },
          high: { latitude: box.north, longitude: box.east },
        },
      },
    }),
  })

  if (res.ok) {
    const data = await res.json()
    const p = data?.places?.[0]
    const lat = p?.location?.latitude
    const lng = p?.location?.longitude
    if (p?.formattedAddress && typeof lat === 'number' && typeof lng === 'number' && inBox(box, lat, lng)) {
      return { address: p.formattedAddress, lat, lng, placeName: p.displayName?.text || name }
    }
    return null // Places worked, there's just no match here
  }

  console.error('[place] Places API (New) failed, trying Geocoding:', res.status, (await res.text()).slice(0, 200))

  const url =
    `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(name)}` +
    `&bounds=${box.south},${box.west}|${box.north},${box.east}&region=us&key=${key}`
  const geo = await fetch(url).then(r => r.json())
  const r = geo?.results?.[0]
  const lat = r?.geometry?.location?.lat
  const lng = r?.geometry?.location?.lng
  // Only accept a real business/building match, not a street or neighborhood centroid.
  const specific = (r?.types || []).some((t: string) =>
    ['establishment', 'point_of_interest', 'premise', 'subpremise', 'street_address'].includes(t))
  if (r && specific && typeof lat === 'number' && typeof lng === 'number' && inBox(box, lat, lng)) {
    return { address: r.formatted_address, lat, lng, placeName: name }
  }
  return null
}

export async function POST(request: Request) {
  const g = await guard(request, 'place', 2_000)
  if ('error' in g) return g.error

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : ''
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  const lat = typeof body.lat === 'number' ? body.lat : NaN
  const lng = typeof body.lng === 'number' ? body.lng : NaN
  const hasGps = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

  const box: Box = hasGps
    ? { south: lat - NEAR_DEG, west: lng - NEAR_DEG, north: lat + NEAR_DEG, east: lng + NEAR_DEG }
    : NYC

  try {
    const found = await findPlace(name, box)
    console.log(`[place] "${name}" ${hasGps ? 'near photo GPS' : 'in NYC'} ->`, found ? found.address : 'no match')
    return NextResponse.json(found ? { found: true, ...found } : { found: false })
  } catch (err) {
    console.error('[place] lookup failed:', err)
    return NextResponse.json({ found: false })
  }
}
