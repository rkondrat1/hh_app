import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

// Server-side client for route handlers. It acts AS THE LOGGED-IN USER (it
// reads their session cookie and uses the public anon key), so every query
// still goes through Row Level Security. We deliberately do not use the
// service-role key here.
export async function createSupabaseServer() {
  const cookieStore = await cookies()

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(list) {
          try {
            list.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
          } catch {
            // Called from a context where cookies are read-only; safe to ignore.
          }
        },
      },
    }
  )
}
