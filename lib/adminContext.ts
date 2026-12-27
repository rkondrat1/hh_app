import type { SupabaseClient, User } from '@supabase/supabase-js'
import { createSupabaseServer } from './supabaseServer'

type AdminContext = { supabase: SupabaseClient; user: User | null; isAdmin: boolean }

// Who is calling, and are they an admin? "Admin" is decided by the database
// (is_admin() reads the profiles table), never by anything the browser sends.
export async function getAdminContext(): Promise<AdminContext> {
  const supabase = await createSupabaseServer()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { supabase, user: null, isAdmin: false }

  const { data, error } = await supabase.rpc('is_admin')
  if (error) console.error('is_admin failed (did you run step2_admin.sql?):', error.message)
  return { supabase, user, isAdmin: data === true }
}
