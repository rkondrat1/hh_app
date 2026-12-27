import { NextResponse } from 'next/server'
import { guard } from '@/lib/apiGuard'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { writeFile, readFile, unlink } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { randomUUID } from 'crypto'

const execFileAsync = promisify(execFile)

// Converts HEIC/HEIF photos to JPEG server-side using macOS's built-in
// `sips` tool (Apple's own HEIF decoder — already on every Mac, no install
// needed). This exists because the two client-side JS options both fall
// short: sharp's prebuilt binaries don't include HEIC support at all
// (patent licensing), and heic2any/libheif-js badly distort colors on
// modern iPhone photos that use wide color gamut / HDR. sips uses the same
// correct decoder macOS itself uses to render HEIC thumbnails, so colors
// come out right.
//
// Trade-off: this only works when the server itself is running on macOS.
// Fine for local dev now; if this app is ever deployed to a Linux host,
// this route will need a different conversion approach at that point.
// A full-size iPhone HEIC is roughly 2-4 MB (about a third more as base64).
const MAX_BODY_BYTES = 8_000_000

export async function POST(request: Request) {
  const g = await guard(request, 'convert', MAX_BODY_BYTES)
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

  // Browsers sometimes label HEIC as application/octet-stream, so accept that
  // too; sips itself rejects anything that isn't a real image.
  const prefix = image.match(/^data:(?:image\/[\w.+-]+|application\/octet-stream);base64,/)
  if (!prefix) {
    return NextResponse.json({ error: 'Unsupported image type' }, { status: 400 })
  }
  const buffer = Buffer.from(image.slice(prefix[0].length), 'base64')

  const id = randomUUID()
  const inputPath = join(tmpdir(), `${id}.heic`)
  const outputPath = join(tmpdir(), `${id}.jpg`)

  try {
    await writeFile(inputPath, buffer)

    await execFileAsync('sips', [
      '-s', 'format', 'jpeg',
      '-s', 'formatOptions', '80',
      '--resampleHeightWidthMax', '1400',
      inputPath,
      '--out', outputPath,
    ])

    const converted = await readFile(outputPath)
    return NextResponse.json({
      image: `data:image/jpeg;base64,${converted.toString('base64')}`,
    })
  } catch (err) {
    console.error('sips conversion failed:', err)
    return NextResponse.json(
      { error: 'Could not convert this photo on the server.' },
      { status: 500 }
    )
  } finally {
    await Promise.allSettled([unlink(inputPath), unlink(outputPath)])
  }
}
