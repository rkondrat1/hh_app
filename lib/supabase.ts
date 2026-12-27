import { createBrowserClient } from '@supabase/ssr'

// Browser client. Unlike the plain supabase-js client, this one keeps the
// login session in cookies, which is what lets our /api routes know who is
// calling. Same `supabase.from(...)` / `supabase.storage` API as before.
export const supabase = createBrowserClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)
