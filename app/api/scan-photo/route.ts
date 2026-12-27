import { NextResponse } from 'next/server'
import { guard } from '@/lib/apiGuard'

// Gemini API (Google AI Studio) has a genuinely free tier that includes
// vision input — no Cloud Billing account required. Get a key at
// https://aistudio.google.com/apikey and set GEMINI_API_KEY in .env.local.
//
// Unlike raw OCR + regex, this sends the photo straight to a model that can
// actually read messy handwriting, odd layouts, and abbreviations the way a
// person would — no pattern-matching rules to maintain.

const PROMPT = `You are reading a photo of a happy hour sign, chalkboard, or menu at a bar or restaurant. Extract only what is actually visible in the photo — never guess or invent information.

- name: the establishment's name, if visible (e.g. on a logo, header, awning, or menu title). Otherwise null.
- days: which day(s) of the week the happy hour applies to. If it says "daily" or "every day", return all 7 days. If no day information is visible, return an empty array.
- dealType: "Food", "Drinks", or "Food & Drinks" based on what's being offered. Otherwise null.
- startTime / endTime: the happy hour time range, converted to 24-hour "HH:MM" format, snapped to the nearest 30 minutes. Otherwise null.`

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: { type: 'STRING', nullable: true },
    days: {
      type: 'ARRAY',
      items: {
        type: 'STRING',
        enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      },
    },
    dealType: { type: 'STRING', nullable: true, enum: ['Food', 'Drinks', 'Food & Drinks'] },
    startTime: { type: 'STRING', nullable: true },
    endTime: { type: 'STRING', nullable: true },
  },
  required: ['days'],
}

// The browser compresses photos to ~300 KB before sending; 3 MB is generous.
const MAX_BODY_BYTES = 3_000_000

export async function POST(request: Request) {
  const g = await guard(request, 'scan', MAX_BODY_BYTES)
  if ('error' in g) return g.error

  let image: unknown
  try {
    ;({ image } = await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  if (typeof image !== 'string' || image.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'No image provided' }, { status: 400 })
  }

  const mimeMatch = image.match(/^data:(image\/(?:jpeg|png|webp));base64,/)
  if (!mimeMatch) {
    return NextResponse.json({ error: 'Unsupported image type' }, { status: 400 })
  }
  const mimeType = mimeMatch[1]
  const base64 = image.slice(mimeMatch[0].length)

  // Try faster models first and fall back if one is overloaded, retired or
  // slow. (The "-latest" alias alone was returning 503 "high demand" after
  // 70+ seconds.) Each attempt is capped by a timer instead of an
  // AbortSignal, because aborting a fetch crashes Next's dev-mode fetch patch.
  // Google retires models and has short "high demand" (503) bursts, so: fast
  // model first, a quick retry of it after a pause, then the bigger model
  // (also retried). Failures come back in a few seconds, so this stays quick.
  const ATTEMPTS: { model: string; timeoutMs: number; delayMs: number }[] = [
    { model: 'gemini-flash-lite-latest', timeoutMs: 20_000, delayMs: 0 },
    { model: 'gemini-flash-lite-latest', timeoutMs: 20_000, delayMs: 2_000 },
    { model: 'gemini-flash-latest', timeoutMs: 30_000, delayMs: 0 },
    { model: 'gemini-flash-latest', timeoutMs: 30_000, delayMs: 3_000 },
  ]

  async function callGemini(model: string) {
    const request = fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: mimeType, data: base64 } }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: RESPONSE_SCHEMA,
          },
        }),
      }
    )
    request.catch(() => {}) // if the timer wins, don't leave an unhandled rejection behind
    return request
  }

  let data: { candidates?: { content?: { parts?: { text?: string }[] } }[] } | null = null
  let lastStatus = 0
  for (const { model, timeoutMs, delayMs } of ATTEMPTS) {
    if (delayMs) await new Promise(r => setTimeout(r, delayMs))
    const t0 = Date.now()
    try {
      const res = await Promise.race([
        callGemini(model),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
      ])
      lastStatus = res.status
      console.log(`[scan] ${model} HTTP ${res.status} in ${Date.now() - t0}ms`)
      if (res.ok) {
        data = await res.json()
        break
      }
      console.error(`[scan] ${model} failed:`, (await res.text()).slice(0, 300))
    } catch (err) {
      console.error(`[scan] ${model} error after ${Date.now() - t0}ms:`, String(err))
    }
  }

  if (!data) {
    return NextResponse.json(
      { error: lastStatus === 429 ? 'Scan service is rate limited — try again shortly' : 'Scan service is busy — try again in a minute' },
      { status: 502 }
    )
  }

  const raw: string | undefined = data?.candidates?.[0]?.content?.parts?.[0]?.text

  if (!raw) {
    console.error('Gemini scan error: empty response', JSON.stringify(data))
    return NextResponse.json({ error: 'Could not read photo' }, { status: 400 })
  }

  let parsed: {
    name?: string | null
    days?: string[]
    dealType?: string | null
    startTime?: string | null
    endTime?: string | null
  }

  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    console.error('Failed to parse Gemini response:', raw, err)
    return NextResponse.json({ error: 'Could not parse response' }, { status: 400 })
  }

  return NextResponse.json({
    name: parsed.name || null,
    days: Array.isArray(parsed.days) ? parsed.days : [],
    dealType: parsed.dealType || null,
    startTime: parsed.startTime || null,
    endTime: parsed.endTime || null,
  })
}
