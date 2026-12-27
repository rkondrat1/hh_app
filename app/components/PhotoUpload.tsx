'use client'

import { useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

export interface ScanResult {
  photoUrl: string | null
  lat: number | null
  lng: number | null
  locationSource: 'photo' | 'place' | null
  address: string
  neighborhood: string
  borough: string
  name: string | null
  dealType: string | null
  days: string[]
  startTime: string | null
  endTime: string | null
}

interface Props {
  userId: string
  onResult: (result: ScanResult) => void
}

// Carries the HTTP status so the UI can tell "daily limit reached" and
// "signed out" apart from a generic failure.
class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(data.error || 'Request failed', res.status)
  return data
}

type Status = 'idle' | 'converting' | 'reading' | 'scanning' | 'done' | 'error'

// iPhones save photos as HEIC/HEIF by default.
function isHeic(file: File): boolean {
  return (
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    /\.(heic|heif)$/i.test(file.name)
  )
}

function readFileAsDataUrl(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl)
  return res.blob()
}

// Downscale + compress in-browser before upload/scan — keeps Storage usage
// and the Gemini request payload small (free tiers on both). Reliable for
// standard formats (JPEG/PNG); not used for HEIC (see below).
function compressImage(file: File, maxDim = 1400, quality = 0.75): Promise<{ dataUrl: string; blob: Blob }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const reader = new FileReader()
    reader.onload = () => {
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = img.width * scale
        canvas.height = img.height * scale
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('Canvas not supported'))
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/jpeg', quality)
        canvas.toBlob(blob => {
          if (!blob) return reject(new Error('Compression failed'))
          resolve({ dataUrl, blob })
        }, 'image/jpeg', quality)
      }
      img.onerror = reject
      img.src = reader.result as string
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

// HEIC gets converted server-side (see app/api/convert-photo) rather than in
// the browser. The client-side options (heic2any, native <canvas> decoding)
// both distort colors badly on modern iPhone photos with wide color gamut /
// HDR data — this isn't something people should have to work around by
// changing their camera settings, so the app handles it for them.
async function processImage(
  file: File,
  onServerConvert: () => void
): Promise<{ dataUrl: string; blob: Blob }> {
  if (!isHeic(file)) {
    return compressImage(file)
  }

  onServerConvert()
  const rawDataUrl = await readFileAsDataUrl(file)
  const result = await postJson('/api/convert-photo', { image: rawDataUrl })
  if (!result.image) {
    throw new Error('HEIC conversion failed')
  }

  const blob = await dataUrlToBlob(result.image)
  return { dataUrl: result.image, blob }
}

// Looks up the restaurant by name on Google Places and returns the first match
// (near the photo's GPS if it has any, otherwise anywhere in NYC). Never throws:
// any failure just means "no match", and the person types the address instead.
async function lookupPlace(
  name: string, lat: number | null, lng: number | null
): Promise<{ address: string; lat: number; lng: number } | null> {
  try {
    const res = await fetch('/api/lookup-place', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, lat, lng }),
    })
    if (!res.ok) return null
    const data = await res.json()
    return data.found ? { address: data.address, lat: data.lat, lng: data.lng } : null
  } catch {
    return null
  }
}

// Prefer the GPS coordinates embedded in the photo itself (where it was
// actually taken) over the browser's current location, which is only right
// if you're scanning the photo on the spot. Must run on the original file —
// HEIC conversion and canvas compression both strip EXIF data.
// exifr only recognises a HEIC file if its leading "ftyp" header box is 50
// bytes or smaller, but newer iPhone photos list more compatible brands than
// that, so exifr rejects them as "Unknown file format" even though the GPS is
// right there. Workaround: in a memory copy, rewrite that header as a small
// ftyp box followed by a "free" filler box of the SAME total size, so every
// later offset in the file stays valid.
async function patchHeicHeader(file: Blob): Promise<Uint8Array | null> {
  const buf = new Uint8Array(await file.arrayBuffer())
  if (buf.length < 32) return null
  const dv = new DataView(buf.buffer)
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3])
  const put = (o: number, s: string) => { for (let i = 0; i < 4; i++) buf[o + i] = s.charCodeAt(i) }
  if (tag(4) !== 'ftyp') return null
  const size = dv.getUint32(0)
  if (size <= 50 || size > buf.length - 8) return null // already fine, or not a normal header

  dv.setUint32(0, 24)            // new ftyp box: 24 bytes
  put(4, 'ftyp'); put(8, 'heic') // major brand
  dv.setUint32(12, 0)            // minor version
  put(16, 'heic'); put(20, 'heic') // compatible brands
  dv.setUint32(24, size - 24)    // filler box covering the rest of the old header
  put(28, 'free')
  return buf
}

async function readGps(input: File | Blob | Uint8Array): Promise<{ lat: number; lng: number } | null> {
  const exifr = await import('exifr')
  const gps = await exifr.gps(input as Blob)
  if (gps && typeof gps.latitude === 'number' && typeof gps.longitude === 'number') {
    return { lat: gps.latitude, lng: gps.longitude }
  }
  return null
}

async function getPhotoGps(file: File | Blob, label = 'file'): Promise<{ lat: number; lng: number } | null> {
  try {
    const found = await readGps(file)
    console.log('[exif]', label, 'gps =', found)
    return found
  } catch (err) {
    console.warn('[exif] first attempt failed for', label, String(err))
  }
  try {
    const patched = await patchHeicHeader(file)
    if (patched) {
      const found = await readGps(patched)
      console.log('[exif]', label, 'gps (patched HEIC header) =', found)
      return found
    }
  } catch (err) {
    console.warn('[exif] patched attempt failed for', label, String(err))
  }
  return null
}

export default function PhotoUpload({ userId, onResult }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [locationSource, setLocationSource] = useState<'photo' | 'place' | null>(null)

  async function handleFile(file: File) {
    setError(null)
    setLocationSource(null)

    try {
      // Check for GPS EXIF data on the original file before HEIC conversion
      // or canvas compression strip it out.
      const photoGpsPromise = getPhotoGps(file, file.name)

      setStatus('reading')
      const { dataUrl, blob } = await processImage(file, () => setStatus('converting'))
      setPreview(dataUrl)
      setStatus('scanning')

      let scanFailure: string | null = null
      const [photoGpsOriginal, scanRes] = await Promise.all([
        photoGpsPromise,
        // Same as before: if Gemini just can't read the photo, carry on with
        // empty fields. Only "signed out" and "limit reached" stop the flow.
        postJson('/api/scan-photo', { image: dataUrl }).catch(err => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 429)) throw err
          scanFailure = err instanceof ApiError ? `${err.status}: ${err.message}` : String(err)
          console.error('scan-photo failed:', err)
          return {} as Record<string, never>
        }),
      ])

      // Last resort for HEIC: the server-converted JPEG may have kept the GPS tags.
      const photoGps = photoGpsOriginal ?? (isHeic(file) ? await getPhotoGps(blob, 'converted jpeg') : null)

      // No "use my current location" fallback: the address comes from the photo's
      // own GPS, or from looking up the restaurant name the scan found.
      let lat: number | null = photoGps ? photoGps.lat : null
      let lng: number | null = photoGps ? photoGps.lng : null
      let source_: 'photo' | 'place' | null = photoGps ? 'photo' : null
      let address = '', neighborhood = '', borough = ''

      if (scanRes.name) {
        const place = await lookupPlace(scanRes.name, lat, lng)
        if (place) {
          address = place.address
          lat = place.lat
          lng = place.lng
          source_ = 'place'
        }
      }
      setLocationSource(source_)

      if (lat != null && lng != null) {
        // Not fatal: if this fails (or the daily geocode limit is hit) the
        // person can still fill these in by hand.
        const geoRes: Partial<Record<'address' | 'neighborhood' | 'borough', string>> =
          await fetch(`/api/reverse-geocode?lat=${lat}&lng=${lng}`)
            .then(r => (r.ok ? r.json() : {}))
            .catch(() => ({}))
        if (!address) address = geoRes.address || ''
        neighborhood = geoRes.neighborhood || ''
        borough = geoRes.borough || ''
      }

      let photoUrl: string | null = null
      // Storage policy only allows writes inside the user's own folder.
      const fileName = `${userId}/${crypto.randomUUID()}.jpg`
      const { error: uploadError } = await supabase.storage
        .from('deal-photos')
        .upload(fileName, blob, { contentType: 'image/jpeg' })

      if (uploadError) {
        console.error('Photo upload failed:', uploadError)
      } else {
        photoUrl = supabase.storage.from('deal-photos').getPublicUrl(fileName).data.publicUrl
      }

      setStatus('done')
      if (scanFailure) {
        setError(`The scan didn't work (${scanFailure}) — fields were left blank. Fill them in by hand.`)
      }
      onResult({
        photoUrl,
        lat, lng, locationSource: source_, address, neighborhood, borough,
        name: scanRes.name || null,
        dealType: scanRes.dealType || null,
        days: Array.isArray(scanRes.days) ? scanRes.days : [],
        startTime: scanRes.startTime || null,
        endTime: scanRes.endTime || null,
      })
    } catch (err) {
      console.error(err)
      let message: string
      if (err instanceof ApiError && err.status === 429) {
        message = "You've reached today's photo-scan limit. You can still fill in the details by hand."
      } else if (err instanceof ApiError && err.status === 401) {
        message = 'Your session expired — please sign in again.'
      } else if (isHeic(file)) {
        message = 'Could not convert that photo — try a different one, or enter details manually.'
      } else {
        message = 'Could not scan that photo — try again or enter details manually.'
      }
      setError(message)
      setStatus('error')
    }
  }

  return (
    <div className="input-box">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={e => {
          const file = e.target.files?.[0]
          if (file) handleFile(file)
        }}
      />

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={status === 'converting' || status === 'reading' || status === 'scanning'}
        style={{
          width: '100%', padding: '12px', borderRadius: 10,
          border: '1.5px dashed #bbb', background: '#fafafa',
          fontSize: 14, fontWeight: 500, cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        }}
      >
        {status === 'idle' && '📷 Scan a menu or board'}
        {status === 'converting' && 'Converting photo…'}
        {status === 'reading' && 'Reading photo…'}
        {status === 'scanning' && 'Scanning for deal info…'}
        {status === 'done' && '✓ Scanned — check fields below'}
        {status === 'error' && 'Try another photo'}
      </button>

      {preview && (
        // eslint-disable-next-line @next/next/no-img-element -- local data: URL preview, next/image doesn't apply
        <img
          src={preview}
          alt="Scanned menu preview"
          style={{ width: '100%', borderRadius: 10, marginTop: 10, maxHeight: 160, objectFit: 'cover' }}
        />
      )}

      {error && (
        <p style={{ color: '#c0392b', fontSize: 12, marginTop: 6 }}>{error}</p>
      )}

      {status === 'done' && (
        <p style={{ color: '#888', fontSize: 12, marginTop: 6 }}>
          Fields below were auto-filled from the photo — double-check before submitting.
          {locationSource === 'photo' && ' 📍 Location came from the photo itself.'}
          {locationSource === 'place' && ' 📍 Address came from searching for the restaurant name — please verify it.'}
          {locationSource === null && ' ⚠️ Could not determine a location — fill in the address manually.'}
        </p>
      )}
    </div>
  )
}
