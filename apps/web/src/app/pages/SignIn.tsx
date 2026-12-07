import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Navigate, useNavigate } from 'react-router'
import { z } from 'zod'

import { useSessionStatus } from '@/core/access'
import { isBackendConfigured, signIn, SignInError } from '@/data/repositories'
import { ErrorState } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { Label } from '@/design/ui/label'

const credentials = z.object({
  email: z.string().trim().min(1, 'Enter your email.'),
  password: z.string().min(1, 'Enter your password.'),
})
type Credentials = z.infer<typeof credentials>

/**
 * Sign in (spec 8.1): the wordmark and an email and password form.
 *
 * The original has no real authentication and offers a list of demo personas
 * to continue as. Here the form is real: the email and password are checked,
 * and what the user may see follows from who they are. There is no list of
 * people to choose from.
 */
export function SignIn() {
  const status = useSessionStatus()
  const navigate = useNavigate()
  const [failure, setFailure] = useState<string | null>(null)
  const form = useForm<Credentials>({ resolver: zodResolver(credentials), defaultValues: { email: '', password: '' } })
  const { errors, isSubmitting } = form.formState

  // Someone who is already signed in has no business here.
  if (status === 'signed-in') return <Navigate to="/" replace />

  const submit = form.handleSubmit(async ({ email, password }) => {
    setFailure(null)
    try {
      await signIn(email, password)
      // "/" sends the user to where they land (spec 6).
      void navigate('/')
    } catch (error) {
      setFailure(error instanceof SignInError ? error.message : 'Sign-in did not complete. Try again.')
    }
  })

  const fieldError = errors.email?.message ?? errors.password?.message
  const message = fieldError ?? failure

  return (
    <main data-slot="sign-in" className="flex min-h-dvh flex-col items-center bg-background px-4 py-10 md:justify-center">
      <div className="w-full max-w-md space-y-6">
        <p className="text-2xl font-semibold tracking-tight text-foreground">
          AIDEA <span className="font-normal text-muted-foreground">HoReCa</span>
        </p>

        <section aria-labelledby="sign-in-title" className="space-y-4 rounded-lg border border-border bg-surface p-6">
          <div className="space-y-1">
            <h1 id="sign-in-title" className="text-xl font-semibold tracking-tight text-foreground">
              Sign in
            </h1>
            <p className="text-sm text-muted-foreground">Use the email and password of your account.</p>
          </div>
          {isBackendConfigured() ? (
            <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <Label htmlFor="sign-in-email">Email</Label>
                <Input
                  id="sign-in-email"
                  type="email"
                  autoComplete="username"
                  aria-invalid={errors.email ? true : undefined}
                  className="max-md:h-11"
                  {...form.register('email')}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sign-in-password">Password</Label>
                <Input
                  id="sign-in-password"
                  type="password"
                  autoComplete="current-password"
                  aria-invalid={errors.password ? true : undefined}
                  className="max-md:h-11"
                  {...form.register('password')}
                />
              </div>
              {message ? (
                <p role="alert" data-slot="sign-in-error" className="text-sm text-destructive">
                  {message}
                </p>
              ) : null}
              <Button type="submit" size="lg" className="w-full max-md:h-11" disabled={isSubmitting}>
                {isSubmitting ? 'Signing in' : 'Sign in'}
              </Button>
            </form>
          ) : (
            <ErrorState
              size="sm"
              title="Sign-in is not set up"
              message="This page was started without its sign-in settings. Ask whoever set it up."
            />
          )}
        </section>
      </div>
    </main>
  )
}
