'use client'

import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import TurnstileWidget, { TURNSTILE_SITE_KEY } from './TurnstileWidget'

interface Props {
  mode: 'login' | 'signup'
  onSuccess: () => void
  onSwitch?: () => void // omit to hide the log in / sign up toggle
}

export default function AuthForm({ mode, onSuccess, onSwitch }: Props) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const [captchaReset, setCaptchaReset] = useState(0)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setNotice(null)

    if (!email.trim() || !password) {
      setError('Enter your email and password.')
      return
    }
    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.')
      return
    }

    if (TURNSTILE_SITE_KEY && !captchaToken) {
      setError('Please wait for the verification check to finish, then try again.')
      return
    }

    setBusy(true)
    try {
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(), password, options: { captchaToken: captchaToken ?? undefined },
        })
        if (error) {
          setError(error.message)
          return
        }
        onSuccess()
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: window.location.origin, captchaToken: captchaToken ?? undefined },
        })
        if (error) {
          setError(error.message)
          return
        }
        if (data.session) {
          onSuccess() // email confirmation is off: already signed in
        } else {
          setNotice('Check your email and click the confirmation link, then come back and sign in.')
        }
      }
    } finally {
      setBusy(false)
      // A Turnstile token works once, so get a fresh one for any retry.
      if (TURNSTILE_SITE_KEY) {
        setCaptchaToken(null)
        setCaptchaReset(n => n + 1)
      }
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>{mode === 'login' ? 'Sign in' : 'Create account'}</h2>

      <div className="input-box">
        <input
          placeholder="Email" type="email" autoComplete="email"
          value={email} onChange={e => setEmail(e.target.value)}
        />
      </div>
      <div className="input-box">
        <input
          placeholder="Password" type="password"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          value={password} onChange={e => setPassword(e.target.value)}
        />
      </div>

      <TurnstileWidget onToken={setCaptchaToken} resetSignal={captchaReset} />

      {error && <p style={{ color: '#c0392b', fontSize: 12, margin: '0 0 10px' }}>{error}</p>}
      {notice && <p style={{ color: '#2d7a4b', fontSize: 12, margin: '0 0 10px' }}>{notice}</p>}

      <button className="btn" type="submit" disabled={busy}>
        {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}
      </button>

      {onSwitch && (
        <p
          style={{ textAlign: 'center', marginTop: 14, fontSize: 13, color: '#888', cursor: 'pointer' }}
          onClick={onSwitch}
        >
          {mode === 'login' ? 'No account? Sign up' : 'Already have an account? Log in'}
        </p>
      )}
    </form>
  )
}
