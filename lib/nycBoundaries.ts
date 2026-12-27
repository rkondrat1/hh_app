export async function fetchBoroughBoundary(borough: string) {
  const boroughNames: Record<string, string> = {
    'Manhattan': 'Manhattan',
    'Brooklyn': 'Brooklyn',
    'Queens': 'Queens',
    'Bronx': 'The Bronx',
    'Staten Island': 'Staten Island',
  }
  const name = boroughNames[borough]
  if (!name) return null

  const url = `https://data.cityofnewyork.us/resource/7t3b-ywvw.json?boro_name=${encodeURIComponent(name)}`
  const res = await fetch(url)
  const data = await res.json()
  if (!data.length) return null
  return data[0].the_geom as GeoJSON.Geometry
}

export async function fetchNeighborhoodBoundary(neighborhood: string) {
  const url = `https://data.cityofnewyork.us/resource/jp9i-3b7y.json?ntaname=${encodeURIComponent(neighborhood)}`
  const res = await fetch(url)
  const data = await res.json()
  if (!data.length) return null
  return data[0].the_geom as GeoJSON.Geometry
}

interface NtaFeature {
  ntaname: string
  boro_name: string
  the_geom: GeoJSON.Geometry
}

// Cached in-memory per server process — NYC's neighborhood boundaries don't
// change, so there's no reason to re-fetch ~260 rows on every scan.
let ntaCache: NtaFeature[] | null = null

async function loadNtaFeatures(): Promise<NtaFeature[]> {
  if (ntaCache) return ntaCache
  const url = 'https://data.cityofnewyork.us/resource/jp9i-3b7y.json?$select=ntaname,boro_name,the_geom&$limit=400'
  const res = await fetch(url)
  if (!res.ok) throw new Error(`NTA fetch failed: ${res.status}`)
  ntaCache = await res.json()
  return ntaCache!
}

// Point-in-polygon lookup against NYC's own Neighborhood Tabulation Area
// boundaries — far more reliable for NYC neighborhood names (e.g. "Greenwich
// Village") than Google's geocoder, which often only resolves down to the
// borough level. Done with @turf/boolean-point-in-polygon locally rather than
// a Socrata spatial $where clause, since the latter proved unreliable here.
export async function fetchNeighborhoodForPoint(
  lat: number,
  lng: number
): Promise<{ neighborhood: string; borough: string } | null> {
  try {
    const [{ default: booleanPointInPolygon }, { point }, features] = await Promise.all([
      import('@turf/boolean-point-in-polygon'),
      import('@turf/helpers'),
      loadNtaFeatures(),
    ])

    const pt = point([lng, lat])

    for (const f of features) {
      if (!f.the_geom) continue
      try {
        if (booleanPointInPolygon(pt, f.the_geom as GeoJSON.Polygon | GeoJSON.MultiPolygon)) {
          const borough = f.boro_name === 'The Bronx' ? 'Bronx' : f.boro_name
          return { neighborhood: f.ntaname, borough }
        }
      } catch {
        continue // skip any malformed geometry rather than fail the whole lookup
      }
    }
    return null
  } catch (err) {
    console.error('NTA point lookup failed:', err)
    return null
  }
}