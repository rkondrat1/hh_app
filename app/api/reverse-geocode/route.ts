import { NextResponse } from 'next/server'
import { guard } from '@/lib/apiGuard'
import { fetchNeighborhoodForPoint } from '@/lib/nycBoundaries'

// Google returns NYC boroughs under different component types depending on
// the address — normalize whatever we find to a clean borough name.
const BOROUGH_MAP: Record<string, string> = {
  'Manhattan': 'Manhattan',
  'Brooklyn': 'Brooklyn',
  'Queens': 'Queens',
  'The Bronx': 'Bronx',
  'Bronx': 'Bronx',
  'Staten Island': 'Staten Island',
}

interface AddressComponent {
  long_name: string
  short_name: string
  types: string[]
}

interface GeocodeResult {
  formatted_address: string
  address_components: AddressComponent[]
}

export async function GET(request: Request) {
  const g = await guard(request, 'geocode', 2_000)
  if ('error' in g) return g.error

  const { searchParams } = new URL(request.url)
  // Parse to real numbers (the old code pasted the raw query string into the
  // Google URL, which let a caller inject extra URL parameters).
  const latNum = Number(searchParams.get('lat'))
  const lngNum = Number(searchParams.get('lng'))

  if (
    !searchParams.get('lat') || !searchParams.get('lng') ||
    !Number.isFinite(latNum) || !Number.isFinite(lngNum) ||
    Math.abs(latNum) > 90 || Math.abs(lngNum) > 180
  ) {
    return NextResponse.json({ error: 'lat and lng must be valid coordinates' }, { status: 400 })
  }

  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${latNum},${lngNum}&key=${process.env.GOOGLE_GEOCODING_KEY}`

  const [geoRes, ntaLookup] = await Promise.all([
    fetch(url).then(r => r.json()),
    fetchNeighborhoodForPoint(latNum, lngNum),
  ])

  if (geoRes.status !== 'OK' || !geoRes.results?.length) {
    return NextResponse.json({ error: 'Reverse geocoding failed', status: geoRes.status }, { status: 400 })
  }

  const results: GeocodeResult[] = geoRes.results
  const result = results[0]
  const components = result.address_components || []

  // Google-derived fallbacks — used only if the NYC neighborhood-boundary
  // lookup above didn't return a match (e.g. the point falls outside NYC).
  const googleNeighborhood = components.find(
    c => c.types.includes('neighborhood') || c.types.includes('sublocality_level_1')
  )?.long_name || ''

  const boroughRaw = components.find(
    c => c.types.includes('sublocality') || c.types.includes('political')
  )?.long_name || ''

  const neighborhood = ntaLookup?.neighborhood || googleNeighborhood
  const borough = ntaLookup?.borough || BOROUGH_MAP[boroughRaw] || ''

  return NextResponse.json({
    address: result.formatted_address || '',
    neighborhood,
    borough,
  })
}
