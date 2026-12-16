export function AutomationAccountFields({ busy, optional = false }: { busy: boolean; optional?: boolean }) {
  return (
    <fieldset className="space-y-2" disabled={busy}>
      <legend className="font-medium">Save a test account for automation</legend>
      <p className="text-xs text-muted-foreground">
        Use a dedicated account. Appraise saves it in macOS Keychain or Windows Credential Manager for this environment.{' '}
        {optional && 'Leave both fields blank for exploration only.'}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['username', 'password'] as const).map(key => (
          <label className="text-xs" key={key}>
            {key === 'username' ? 'Test username' : 'Test password'}
            <input
              className="mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm"
              name={key}
              type={key === 'password' ? 'password' : 'text'}
              autoComplete={key === 'password' ? 'new-password' : 'off'}
              maxLength={key === 'username' ? 200 : 512}
            />
          </label>
        ))}
      </div>
    </fieldset>
  )
}
