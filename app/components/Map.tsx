'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import ReactMap, { Marker, Popup, NavigationControl, GeolocateControl, Source, Layer } from 'react-map-gl'
import type { MapRef } from 'react-map-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import { supabase } from '@/lib/supabase'
import PlacesAutocomplete from './PlacesAutocomplete'
import PhotoUpload, { ScanResult } from './PhotoUpload'
import { fetchBoroughBoundary } from '@/lib/nycBoundaries'
import bbox from '@turf/bbox'
import { featureCollection, feature } from '@turf/helpers'
import FilterBar from './FilterBar'
import AuthForm from './AuthForm'
import Link from 'next/link'
import type { User } from '@supabase/supabase-js'

// ── Types ─────────────────────────────────────────────────────────────────
interface Restaurant {
  id: number
  name: string
  address: string
  neighborhood: string
  borough: string
  deal_type: string | null
  deal_start_time: string | null
  deal_end_time: string | null
  deal_day_of_week: string
  photo_url: string | null
  lat: number
  lng: number
}

interface DealRow {
  id: number
  deal_type: string | null
  deal_start_time: string | null
  deal_end_time: string | null
  deal_day_of_week: string
  photo_url: string | null
}

interface EstablishmentRow {
  name: string
  address: string
  neighborhood: string | null
  borough: string | null
  lat: number
  lng: number
  deals: DealRow[]
}

type FilterKey = 'borough' | 'day'
type Filters = Record<FilterKey, string | null>
type ModalType = 'login' | 'signup' | 'account' | 'add-deal' | null

const DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']
const BOROUGHS = ['Manhattan','Brooklyn','Queens','Bronx','Staten Island']

const TIME_OPTIONS: { value: string; label: string }[] = [
  { value: 'allday', label: 'All day' },
  ...Array.from({ length: 33 }, (_, i) => {
    const startMinutes = 10 * 60
    const totalMinutes = startMinutes + i * 30
    const hours24 = Math.floor(totalMinutes / 60) % 24
    const minutes = totalMinutes % 60 === 0 ? '00' : '30'
    const value = `${String(hours24).padStart(2, '0')}:${minutes}`
    const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12
    const ampm = hours24 < 12 ? 'AM' : 'PM'
    const label = `${hours12}:${minutes} ${ampm}`
    return { value, label }
  })
]

function formatTime(t: string): string {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  const hours12 = h % 12 === 0 ? 12 : h % 12
  const ampm = h < 12 ? 'AM' : 'PM'
  return `${hours12}:${String(m).padStart(2, '0')} ${ampm}`
}

// ---- Grouping a place's per-day deal rows into one readable schedule --------
// (Deals are stored one row per day, so Mon-Fri is five rows. Plain objects are
// used instead of Map here because this component is itself named Map.)
const estKey = (r: Restaurant) => `${r.name}|${r.address}|${r.lat}|${r.lng}`
const shortDay = (i: number) => DAYS[i].slice(0, 3)

// ['Monday','Tuesday','Wednesday','Thursday','Friday'] -> 'Mon–Fri'
function formatDays(days: string[]): string {
  const idx = [...new Set(days.map(d => DAYS.indexOf(d)).filter(i => i >= 0))].sort((x, y) => x - y)
  if (idx.length === 7) return 'Every day'
  const runs: number[][] = []
  for (const i of idx) {
    const last = runs[runs.length - 1]
    if (last && i === last[last.length - 1] + 1) last.push(i)
    else runs.push([i])
  }
  return runs
    .map(run => (run.length >= 3 ? `${shortDay(run[0])}–${shortDay(run[run.length - 1])}` : run.map(shortDay).join(', ')))
    .join(', ')
}

interface Schedule { days: string; start: string | null; end: string | null; type: string | null }

// Every distinct schedule (days + times + type) this place has, e.g.
// "Mon–Fri · 3:00 PM – 6:30 PM" and "Sat–Sun · 12:00 PM – 4:00 PM".
function schedulesFor(r: Restaurant, all: Restaurant[]): Schedule[] {
  const key = estKey(r)
  const groups: Record<string, { days: string[]; start: string | null; end: string | null; type: string | null }> = {}
  for (const x of all) {
    if (estKey(x) !== key) continue
    const k = [x.deal_type, x.deal_start_time, x.deal_end_time].join('|')
    const g = groups[k] ?? (groups[k] = { days: [], start: x.deal_start_time, end: x.deal_end_time, type: x.deal_type })
    g.days.push(x.deal_day_of_week)
  }
  return Object.values(groups)
    .map(g => ({ g, first: Math.min(...g.days.map(d => DAYS.indexOf(d)).filter(i => i >= 0)) }))
    .sort((a, b) => a.first - b.first)
    .map(({ g }) => ({ days: formatDays(g.days), start: g.start, end: g.end, type: g.type }))
}

const scheduleText = (s: Schedule) =>
  s.start && s.end ? `${s.days} · ${formatTime(s.start)} – ${formatTime(s.end)}` : s.days

export default function Map() {
  const mapRef                              = useRef<MapRef>(null)
  const [restaurants, setRestaurants]       = useState<Restaurant[]>([])
  const [popup, setPopup]                   = useState<Restaurant | null>(null)
  const [detailDeal, setDetailDeal]         = useState<Restaurant | null>(null)
  const [modal, setModal]                   = useState<ModalType>(null)
  const [filters, setFilters]               = useState<Filters>({
    borough: null, day: null
  })
  const [form, setForm]                     = useState<Record<string, string>>({})
  const [selectedDays, setSelectedDays]     = useState<string[]>([])
  const [boundary, setBoundary]             = useState<GeoJSON.Geometry | null>(null)
  const [hasScanned, setHasScanned]         = useState(false)
  const [user, setUser]                     = useState<User | null>(null)
  const [submitting, setSubmitting]         = useState(false)
  const [adminUserId, setAdminUserId]   = useState<string | null>(null)

  // Track who's signed in. getUser() asks the server to verify the session
  // rather than trusting whatever is in local storage.
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setUser(data.user ?? null))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // Is the signed-in user an admin? Only used to show a link; the real check
  // happens on the server for every admin page and action.
  useEffect(() => {
    if (!user) return
    supabase.from('profiles').select('role').eq('id', user.id).maybeSingle()
      .then(({ data }) => setAdminUserId(data?.role === 'admin' ? user.id : null))
  }, [user])
  const isAdmin = !!user && adminUserId === user.id

  // After a scan, flag any field the scan didn't manage to fill in so it's
  // obvious at a glance what still needs manual attention.
  const missing = (filled: boolean) =>
    hasScanned && !filled ? { borderColor: '#E8593C', background: '#FFF7F2' } : undefined

  const fetchRestaurants = useCallback(async () => {
    const { data: establishments } = await supabase
      .from('establishments')
      .select(`*, deals(*)`)
      // Only approved deals become pins (RLS also lets you read your own
      // pending ones, which we don't want on the public map).
      .eq('deals.status', 'approved')

    if (establishments) {
      const pins: Restaurant[] = (establishments as EstablishmentRow[]).flatMap(e =>
        e.deals.map((d: DealRow) => ({
          id: d.id,
          name: e.name,
          address: e.address,
          neighborhood: e.neighborhood || '',
          borough: e.borough || '',
          lat: e.lat,
          lng: e.lng,
          deal_type: d.deal_type,
          deal_start_time: d.deal_start_time,
          deal_end_time: d.deal_end_time,
          deal_day_of_week: d.deal_day_of_week,
          photo_url: d.photo_url,
        }))
      )
      setRestaurants(pins)
    }
  }, [])

  // Client-side fetch on mount from Supabase — no server data-fetching layer
  // in play here, so this is the standard pattern despite the stricter lint rule.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { fetchRestaurants() }, [fetchRestaurants])

  useEffect(() => {
    async function loadBoundary() {
      if (filters.borough) {
        const geom = await fetchBoroughBoundary(filters.borough)
        setBoundary(geom)
        if (geom && mapRef.current) {
          const fc = featureCollection([feature(geom)])
          const [minLng, minLat, maxLng, maxLat] = bbox(fc)
          mapRef.current.fitBounds(
            [[minLng, minLat], [maxLng, maxLat]],
            { padding: 40, duration: 800 }
          )
        }
        return
      }
      setBoundary(null)
    }
    loadBoundary()
  }, [filters.borough])

  async function handleAddDeal() {
    if (!form.name?.trim()) {
      alert('Please enter the establishment name.')
      return
    }
    if (selectedDays.length === 0) {
      alert('Please select at least one day.')
      return
    }

    const lat = form.lat ? parseFloat(form.lat) : null
    const lng = form.lng ? parseFloat(form.lng) : null
    if (lat == null || lng == null || Number.isNaN(lat) || Number.isNaN(lng)) {
      alert('Please pick an address from the suggestions so we can place it on the map.')
      return
    }

    const deal_start_time = form.deal_start_time === 'allday' || !form.deal_start_time ? null : form.deal_start_time
    const deal_end_time   = form.deal_end_time   === 'allday' || !form.deal_end_time   ? null : form.deal_end_time

    // Saving happens on the server now (validated, rate-limited, and stored
    // as "pending" until it's approved) instead of straight from the browser.
    setSubmitting(true)
    try {
      const res = await fetch('/api/submit-deal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          address: form.address || '',
          website: form.website || '',
          neighborhood: form.neighborhood || '',
          borough: form.borough || '',
          lat,
          lng,
          days: selectedDays,
          deal_type: form.deal_type || null,
          deal_start_time,
          deal_end_time,
          photo_url: form.photo_url || null,
        }),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        if (res.status === 401) setModal('login')
        alert(data.error || 'Error saving deal.')
        return
      }
    } finally {
      setSubmitting(false)
    }

    alert('Thanks! Your deal was submitted and will appear on the map once it has been reviewed.')
    closeModal()
  }

  function closeModal() {
    setModal(null)
    setSelectedDays([])
    setForm({})
    setHasScanned(false)
  }

  function handlePhotoScan(result: ScanResult) {
    setForm(p => ({
      ...p,
      name: result.name || p.name,
      address: result.address || p.address,
      lat: result.lat != null ? String(result.lat) : p.lat,
      lng: result.lng != null ? String(result.lng) : p.lng,
      neighborhood: result.neighborhood || p.neighborhood,
      borough: result.borough || p.borough,
      deal_type: result.dealType || p.deal_type,
      deal_start_time: result.startTime || p.deal_start_time,
      deal_end_time: result.endTime || p.deal_end_time,
      photo_url: result.photoUrl || p.photo_url,
    }))
    if (result.days.length > 0) setSelectedDays(result.days)
    setHasScanned(true)
  }

  const FILTERS = {
    borough: [...new Set(restaurants.map(r => r.borough).filter(Boolean))],
    day:     DAYS,
  }

  const filtered = restaurants.filter(r => {
    if (filters.borough && r.borough           !== filters.borough)      return false
    if (filters.day     && r.deal_day_of_week   !== filters.day)         return false
    return true
  })

  // One pin per place (not one per day), keeping whichever row matches the filters.
  const seenPlaces = new Set<string>()
  const pinRows = filtered.filter(r => {
    const k = estKey(r)
    if (seenPlaces.has(k)) return false
    seenPlaces.add(k)
    return true
  })

  // What the popup shows: every schedule at the clicked place, and a photo
  // (this row's, or any other row's from the same place).
  const popupSchedules = popup ? schedulesFor(popup, restaurants) : []
  const popupPhoto = popup
    ? popup.photo_url ?? restaurants.find(x => estKey(x) === estKey(popup) && x.photo_url)?.photo_url ?? null
    : null
  const detailSchedules = detailDeal ? schedulesFor(detailDeal, restaurants) : []

  const toggleFilter = (key: FilterKey, val: string) =>
    setFilters(f => ({ ...f, [key]: f[key] === val ? null : val }))

  return (
    <>
      <div id="map">
        <ReactMap
          ref={mapRef}
          mapboxAccessToken={process.env.NEXT_PUBLIC_MAPBOX_TOKEN}
          initialViewState={{ longitude: -73.9857, latitude: 40.7128, zoom: 12 }}
          style={{ width: '100%', height: '100vh' }}
          mapStyle="mapbox://styles/mapbox/streets-v12"
          onClick={() => setPopup(null)}
        >
          <NavigationControl position="bottom-right" />
          <GeolocateControl position="bottom-right" />

          {/* Borough / neighborhood boundary */}
          {boundary && (
            <Source
              id="boundary"
              type="geojson"
              data={{ type: 'Feature', geometry: boundary, properties: {} }}>
              <Layer
                id="boundary-fill"
                type="fill"
                paint={{ 'fill-color': '#E8593C', 'fill-opacity': 0.08 }}
              />
              <Layer
                id="boundary-line"
                type="line"
                paint={{ 'line-color': '#E8593C', 'line-width': 2, 'line-opacity': 0.8 }}
              />
            </Source>
          )}

          {pinRows.map(r => (
            <Marker key={estKey(r)} longitude={r.lng} latitude={r.lat} anchor="bottom"
              onClick={(e: { originalEvent: MouseEvent }) => { e.originalEvent.stopPropagation(); setPopup(r) }}>
              <div style={{
                width: 14, height: 14, borderRadius: '50%',
                background: '#E8593C', border: '2.5px solid white',
                boxShadow: '0 1px 4px rgba(0,0,0,0.3)', cursor: 'pointer'
              }}/>
            </Marker>
          ))}

          {popup && (
            <Popup longitude={popup.lng} latitude={popup.lat}
              anchor="bottom" offset={20} closeOnClick={false} maxWidth="360px"
              onClose={() => setPopup(null)}>
              <div className="popup-card">
                <h3>{popup.name}</h3>
                <p><span>📍</span>{popup.address}</p>
                {popupSchedules.map((sc, i) => (
                  <p key={i}><span>🕒</span>{scheduleText(sc)}</p>
                ))}
                {[...new Set(popupSchedules.map(sc => sc.type).filter((t): t is string => !!t))].map(t => (
                  <span key={t} className="deal-tag">{t}</span>
                ))}
                {popupPhoto && (
                  <button
                    type="button"
                    className="popup-photo-link"
                    onClick={(e: React.MouseEvent) => { e.stopPropagation(); setDetailDeal({ ...popup, photo_url: popupPhoto }); setPopup(null) }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- Supabase Storage URL, no next/image remote config for this domain */}
                    <img
                      src={popupPhoto ?? undefined}
                      alt={`${popup.name} happy hour photo`}
                      className="popup-photo"
                    />
                    <span className="popup-photo-caption">View deal</span>
                  </button>
                )}
              </div>
            </Popup>
          )}
        </ReactMap>
      </div>

      <div className="title-bar">NYC Happy Hour Finder</div>

      <div className="top-right-buttons">
        <button className="icon-btn" onClick={() => setModal(user ? 'account' : 'login')}
          title={user ? 'Account' : 'Login'}>👤</button>
        <button className="icon-btn" onClick={() => setModal(user ? 'add-deal' : 'login')}
          title="Add deal">＋</button>
      </div>

      <FilterBar
        filters={filters}
        boroughs={FILTERS.borough}
        onToggleFilter={toggleFilter}
      />

      {modal && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal-box" onClick={(e: React.MouseEvent) => e.stopPropagation()}>
            <button className="modal-close" onClick={closeModal}>×</button>

            {(modal === 'login' || modal === 'signup') && (
              <AuthForm
                key={modal}
                mode={modal}
                onSuccess={closeModal}
                onSwitch={() => setModal(modal === 'login' ? 'signup' : 'login')}
              />
            )}

            {modal === 'account' && user && (
              <>
                <h2>Account</h2>
                <p style={{ fontSize: 14, color: '#555', margin: '0 0 16px' }}>{user.email}</p>
                {isAdmin && (
                  <Link href="/admin" className="btn"
                    style={{ display: 'block', textAlign: 'center', textDecoration: 'none', marginBottom: 10 }}>
                    Review submissions
                  </Link>
                )}
                <button className="btn" onClick={async () => { await supabase.auth.signOut(); closeModal() }}>
                  Sign out
                </button>
              </>
            )}

            {modal === 'add-deal' && user && (
              <>
                <h2>Add a happy hour deal</h2>

                <PhotoUpload userId={user.id} onResult={handlePhotoScan} />

                <div className="input-box">
                  <input placeholder="Establishment name"
                    value={form.name || ''}
                    style={missing(!!form.name)}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setForm(p => ({ ...p, name: e.target.value }))} />
                </div>

                <PlacesAutocomplete
                  value={form.address}
                  highlightEmpty={hasScanned && !form.address}
                  onPlaceSelect={({ address, lat, lng, neighborhood, borough }) => {
                    setForm(p => ({
                      ...p, address,
                      lat: String(lat), lng: String(lng),
                      neighborhood, borough,
                    }))
                  }}
                />

                {form.address && (
                  <p style={{ fontSize: 12, color: '#888', margin: '-8px 0 14px 2px' }}>
                    📍 {form.address}
                  </p>
                )}

                <div className="input-box">
                  <input placeholder="Neighborhood (auto-filled)"
                    value={form.neighborhood || ''}
                    style={missing(!!form.neighborhood)}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setForm(p => ({ ...p, neighborhood: e.target.value }))} />
                </div>

                <div className="input-box">
                  <select value={form.borough || ''}
                    style={missing(!!form.borough)}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      setForm(p => ({ ...p, borough: e.target.value }))}>
                    <option value="">Borough</option>
                    {BOROUGHS.map(b => <option key={b}>{b}</option>)}
                  </select>
                </div>

                <div className="input-box">
                  <input placeholder="Website"
                    value={form.website || ''}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setForm(p => ({ ...p, website: e.target.value }))} />
                </div>

                <div className="input-box">
                  <label style={{
                    fontSize: 12, marginBottom: 4, display: 'block',
                    color: hasScanned && selectedDays.length === 0 ? '#E8593C' : '#888',
                    fontWeight: hasScanned && selectedDays.length === 0 ? 600 : 400,
                  }}>
                    Day(s) of week
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {DAYS.map(d => (
                      <button key={d} type="button"
                        onClick={() => setSelectedDays(prev =>
                          prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d]
                        )}
                        style={{
                          padding: '5px 12px', borderRadius: 20, border: '1.5px solid',
                          fontSize: 12, cursor: 'pointer',
                          borderColor: selectedDays.includes(d) ? '#111' : '#e0e0e0',
                          background: selectedDays.includes(d) ? '#111' : 'white',
                          color: selectedDays.includes(d) ? 'white' : '#111',
                        }}>
                        {d.slice(0, 3)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="input-box">
                  <select value={form.deal_type || ''}
                    style={missing(!!form.deal_type)}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setForm(p => ({ ...p, deal_type: e.target.value }))}>
                    <option value="">Deal type (optional)</option>
                    {['Food','Drinks','Food & Drinks'].map(t => <option key={t}>{t}</option>)}
                  </select>
                </div>

                <div className="input-box">
                  <label style={{ fontSize: 12, color: '#888', marginBottom: 4, display: 'block' }}>
                    Deal start time (optional)
                  </label>
                  <select value={form.deal_start_time || ''}
                    style={missing(!!form.deal_start_time)}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setForm(p => ({ ...p, deal_start_time: e.target.value }))}>
                    <option value="">Select start time</option>
                    {TIME_OPTIONS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>

                <div className="input-box">
                  <label style={{ fontSize: 12, color: '#888', marginBottom: 4, display: 'block' }}>
                    Deal end time (optional)
                  </label>
                  <select value={form.deal_end_time || ''}
                    style={missing(!!form.deal_end_time)}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setForm(p => ({ ...p, deal_end_time: e.target.value }))}>
                    <option value="">Select end time</option>
                    {TIME_OPTIONS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>

                <button className="btn" onClick={handleAddDeal} disabled={submitting}>
                  {submitting ? 'Submitting…' : 'Submit for review'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {detailDeal && (
        <div className="modal-overlay" onClick={() => setDetailDeal(null)}>
          <div className="modal-box detail-modal" onClick={(e: React.MouseEvent) => e.stopPropagation()}>
            <div className="detail-header">
              <button className="modal-close" onClick={() => setDetailDeal(null)}>×</button>
            </div>
            <div className="detail-grid">
              <div className="detail-info">
                <h2>{detailDeal.name}</h2>
                <p><span>📍</span>{detailDeal.address}</p>
                {detailSchedules.map((sc, i) => (
                  <p key={i}><span>🕒</span>{scheduleText(sc)}</p>
                ))}
                {[...new Set(detailSchedules.map(sc => sc.type).filter((t): t is string => !!t))].map(t => (
                  <span key={t} className="deal-tag">{t}</span>
                ))}
              </div>
              {detailDeal.photo_url && (
                <div className="detail-photo">
                  {/* eslint-disable-next-line @next/next/no-img-element -- Supabase Storage URL, no next/image remote config for this domain */}
                  <img src={detailDeal.photo_url} alt={`${detailDeal.name} happy hour photo`} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
