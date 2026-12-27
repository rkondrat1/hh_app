import { NextResponse } from 'next/server'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { createSupabaseServer } from './supabaseServer'

export type QuotaAction = 'scan' | 'convert' | 'geocode' | 'place' | 'submit'

type GuardOk = { supabase: SupabaseClient; user: User }
type GuardFail = { error: NextResponse }

// Every costly route calls this first. In order it:
//   1. rejects oversized request bodies (cheap check, before reading anything)
//   2. requires a signed-in user                      -> 401
//   3. spends one unit of that user's daily quota and
//      the global daily quota (see consume_quota SQL) -> 429
// If the quota check itself fails we fail CLOSED (503), never open.
export async function guard(
  request: Request,
  action: QuotaAction,
  maxBodyBytes: number
): Promise<GuardOk | GuardFail> {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > maxBodyBytes) {
    return { error: NextResponse.json({ error: 'Request too large' }, { status: 413 }) }
  }

  const supabase = await createSupabaseServer()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return { error: NextResponse.json({ error: 'Please sign in first' }, { status: 401 }) }
  }

  const { data: allowed, error } = await supabase.rpc('consume_quota', { p_action: action })
  if (error) {
    console.error('consume_quota failed:', error)
    return { error: NextResponse.json({ error: 'Service unavailable' }, { status: 503 }) }
  }
  if (!allowed) {
    return {
      error: NextResponse.json(
        { error: 'Daily limit reached — try again tomorrow' },
        { status: 429, headers: { 'Retry-After': '3600' } }
      ),
    }
  }

  return { supabase, user }
}
