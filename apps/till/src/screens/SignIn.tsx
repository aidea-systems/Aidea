import { isBackendConfigured, signIn, SignInError, type SignInFailure } from '@web/data/repositories/session'
import { type FormEvent, useState } from 'react'

import { Frame } from '@/components/Frame'
import { Problem } from '@/components/Problem'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { Label } from '@/design/ui/label'
import { text } from '@/text'

/** The shared sign-in says why it failed; the till says it in its own words. Its English message is for the owner's app. */
const WHY: Record<SignInFailure, string> = {
  not_set_up: text.signIn.notConfigured,
  unreachable: text.signIn.unreachable,
  refused: text.signIn.refused,
  incomplete: text.signIn.failed,
}

/**
 * Signing the tablet in: once, with the email and password of the account it
 * works under. The same sign-in as apps/web. Who is selling is asked later,
 * with a PIN.
 */
export function SignIn() {
  const t = text.signIn
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  if (!isBackendConfigured()) {
    return (
      <Frame title={t.title}>
        <Problem message={t.notConfigured} />
      </Frame>
    )
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (email.trim() === '') return setProblem(t.missingEmail)
    if (password === '') return setProblem(t.missingPassword)
    setProblem(null)
    setBusy(true)
    try {
      // On success the tablet's session changes and the app moves on by itself.
      await signIn(email.trim(), password)
    } catch (error) {
      setProblem(error instanceof SignInError ? WHY[error.reason] : t.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Frame title={t.title} hint={t.hint}>
      <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="till-email">{t.email}</Label>
          <Input id="till-email" type="email" autoComplete="username" className="h-12 text-lg" value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="till-password">{t.password}</Label>
          <Input
            id="till-password"
            type="password"
            autoComplete="current-password"
            className="h-12 text-lg"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <Problem message={problem} />
        <Button type="submit" className="h-14 w-full text-lg" disabled={busy}>
          {busy ? text.loading : t.submit}
        </Button>
      </form>
    </Frame>
  )
}
