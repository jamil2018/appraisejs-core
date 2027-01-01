'use client'

import { Plus } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { createContext, useContext, type ReactNode, useRef, useState, useTransition, type FormEvent } from 'react'

import { registerTargetProjectAction } from '@/actions/target-project/target-project-actions'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { withProjectScope } from '@/lib/project-scope'

import type { PersonalDefaults } from '@/lib/workspace-defaults/defaults'

const Engine = createContext<{ nativeReview: boolean; value: NonNullable<PersonalDefaults['newProjectEngine']> }>({
  nativeReview: false,
  value: 'PLAYWRIGHT',
})

export function useRegistrationEngine() {
  return useContext(Engine)
}

export function RegistrationEngine({
  value,
  nativeReview = false,
  children,
}: {
  nativeReview?: boolean
  value: PersonalDefaults['newProjectEngine']
  children: ReactNode
}) {
  return (
    <Engine.Provider value={{ nativeReview, value: nativeReview ? (value ?? 'PLAYWRIGHT') : 'PLAYWRIGHT' }}>
      {children}
    </Engine.Provider>
  )
}

type TargetKind = 'LOCAL_APP' | 'REMOTE_BLACK_BOX'

const targetKinds: Array<{ value: TargetKind; label: string }> = [
  { value: 'LOCAL_APP', label: 'Local app' },
  { value: 'REMOTE_BLACK_BOX', label: 'Remote app' },
]

export default function RegisterProjectDialog(
  props: {
    triggerVariant?: 'default' | 'outline'
    open?: boolean
    onOpenChange?: (open: boolean) => void
    hideTrigger?: boolean
    onRegistered?: (targetProjectId: string) => void
    nativeReview?: boolean
  } = {},
) {
  const router = useRouter()
  const registration = useRegistrationEngine()
  const nativeReview = props.nativeReview ?? registration.nativeReview
  const preferredEngine = registration.value
  const [internalOpen, setInternalOpen] = useState(false)
  const open = props.open ?? internalOpen
  const setOpen = props.onOpenChange ?? setInternalOpen
  const [targetKind, setTargetKind] = useState<TargetKind>('LOCAL_APP')
  const [override, setAutomationFramework] = useState<'PLAYWRIGHT' | 'SELENIUM'>()
  const automationFramework = override ?? preferredEngine
  const [targetLocation, setTargetLocation] = useState('')
  const [environmentUrl, setEnvironmentUrl] = useState('')
  const [environmentName, setEnvironmentName] = useState('Local')
  const [displayName, setDisplayName] = useState('')
  const [description, setDescription] = useState('')
  const [isPending, startTransition] = useTransition()
  const [registrationError, setRegistrationError] = useState('')
  const [urlError, setUrlError] = useState('')
  const initialFocus = useRef<HTMLButtonElement>(null)
  const submitting = useRef(false)
  const managedWorkspaceId = useRef<string>(null)

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    setRegistrationError('')
    if (targetKind === 'REMOTE_BLACK_BOX') {
      const url = URL.parse(targetLocation.trim())
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        setUrlError('Enter a valid HTTP or HTTPS URL without credentials.')
        document.getElementById('project-target-location')?.focus()
        return
      }
    }
    submitting.current = true
    startTransition(async () => {
      const project = {
        displayName: displayName.trim() || undefined,
        description,
        automationFramework: nativeReview ? automationFramework : ('PLAYWRIGHT' as const),
      }
      const environment = environmentUrl.trim() ? { name: environmentName, baseUrl: environmentUrl } : undefined
      const response = await registerTargetProjectAction({
        ...project,
        ...(targetKind === 'LOCAL_APP'
          ? { managedWorkspaceId: (managedWorkspaceId.current ??= crypto.randomUUID()), environment }
          : { url: targetLocation }),
      }).catch(() => ({
        success: false as const,
        data: undefined,
        message: 'Could not confirm registration. Check Projects before retrying.',
      }))
      submitting.current = false
      if (!response.success || !response.data) {
        setRegistrationError(response.message || 'Project registration failed. Check the details and retry.')
        return
      }
      setTargetLocation('')
      setDisplayName('')
      setDescription('')
      setEnvironmentUrl('')
      setEnvironmentName('Local')
      setAutomationFramework(undefined)
      managedWorkspaceId.current = null
      setOpen(false)
      toast({ title: 'Project registered' })
      if (props.onRegistered) {
        props.onRegistered(response.data.targetProjectId)
      } else {
        router.replace(withProjectScope('/projects', response.data.targetProjectId))
      }
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (submitting.current) return
        setRegistrationError('')
        setOpen(next)
      }}
    >
      {!props.hideTrigger && (
        <DialogTrigger render={<Button variant={props.triggerVariant} />}>
          <Plus aria-hidden="true" data-icon="inline-start" />
          Register project
        </DialogTrigger>
      )}
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere]"
        initialFocus={initialFocus}
        closeDisabled={isPending}
      >
        <DialogHeader>
          <DialogTitle>Register project</DialogTitle>
          <DialogDescription>Choose the type of app you want to test.</DialogDescription>
        </DialogHeader>
        <form onSubmit={register} onChange={() => setRegistrationError('')}>
          <fieldset disabled={isPending} className="flex min-w-0 flex-col gap-4">
            {nativeReview && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="project-native-framework">Automation framework</Label>
                <select
                  id="project-native-framework"
                  className="rounded-md border bg-background p-2 text-sm"
                  value={automationFramework}
                  onChange={event =>
                    setAutomationFramework(event.target.value === 'SELENIUM' ? 'SELENIUM' : 'PLAYWRIGHT')
                  }
                >
                  <option value="PLAYWRIGHT">Playwright</option>
                  <option value="SELENIUM">Selenium</option>
                </select>
                <p className="text-xs text-muted-foreground">
                  Review the generated source before starting a native run. The selected engine is fixed for this
                  project.
                </p>
              </div>
            )}
            <div role="group" className="flex flex-wrap gap-2" aria-label="Target kind">
              {targetKinds.map(({ value, label }) => (
                <Button
                  key={value}
                  ref={value === 'LOCAL_APP' ? initialFocus : undefined}
                  type="button"
                  aria-pressed={targetKind === value}
                  variant={targetKind === value ? 'default' : 'outline'}
                  onClick={() => {
                    if (value !== targetKind) setTargetLocation('')
                    setUrlError('')
                    setRegistrationError('')
                    setTargetKind(value)
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            {targetKind === 'REMOTE_BLACK_BOX' && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="project-target-location">Remote app URL</Label>
                <Input
                  id="project-target-location"
                  required
                  inputMode="url"
                  aria-invalid={Boolean(urlError)}
                  aria-describedby={urlError ? 'project-target-error' : undefined}
                  value={targetLocation}
                  onChange={event => {
                    setTargetLocation(event.target.value)
                    setUrlError('')
                  }}
                  placeholder="https://example.com"
                />
                {urlError && (
                  <p id="project-target-error" role="alert" className="text-sm text-danger">
                    {urlError}
                  </p>
                )}
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Label htmlFor="project-display-name">
                {targetKind === 'LOCAL_APP' ? 'Project name' : 'Project name (optional)'}
              </Label>
              <Input
                id="project-display-name"
                required={targetKind === 'LOCAL_APP'}
                value={displayName}
                onChange={event => setDisplayName(event.target.value)}
              />
            </div>
            {targetKind === 'LOCAL_APP' && (
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-sm font-medium">Project environment</legend>
                <Label htmlFor="project-environment-url">Local app URL (optional)</Label>
                <Input
                  id="project-environment-url"
                  type="url"
                  aria-describedby={registrationError && environmentUrl.trim() ? 'registration-error' : undefined}
                  value={environmentUrl}
                  onChange={event => setEnvironmentUrl(event.target.value)}
                  placeholder="http://localhost:3000"
                />
                {environmentUrl.trim() && (
                  <>
                    <Label htmlFor="project-environment-name">Environment name</Label>
                    <Input
                      id="project-environment-name"
                      value={environmentName}
                      onChange={event => setEnvironmentName(event.target.value)}
                      maxLength={60}
                      required
                    />
                  </>
                )}
                <p className="text-sm text-muted-foreground">
                  Use a loopback URL for an app you own or are authorized to test.
                </p>
              </fieldset>
            )}
            <div className="flex flex-col gap-2">
              <Label htmlFor="project-description">Description (optional)</Label>
              <Textarea
                id="project-description"
                value={description}
                onChange={event => setDescription(event.target.value)}
                placeholder="What are you testing?"
              />
            </div>
            {!nativeReview && (
              <fieldset className="space-y-1.5 rounded-md border border-border/65 px-3 py-2 text-sm">
                <legend className="px-1 font-medium">Automation framework</legend>
                <RadioGroup
                  name="automation-framework"
                  defaultValue={automationFramework}
                  disabled={isPending}
                  aria-label="Automation framework"
                >
                  <label className="flex items-center gap-2">
                    <RadioGroupItem value="PLAYWRIGHT" aria-label="Playwright" />
                    Playwright
                  </label>
                </RadioGroup>
                <p className="text-xs text-muted-foreground">
                  Use Playwright for browser automation and standalone export for this project.
                </p>
              </fieldset>
            )}
            {registrationError && (
              <p
                id="registration-error"
                ref={node => {
                  node?.focus()
                }}
                role="alert"
                tabIndex={-1}
                className="app-focus rounded-lg border border-danger-border bg-danger-surface p-3 text-sm text-danger"
              >
                {registrationError}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending || !(targetKind === 'LOCAL_APP' ? displayName : targetLocation).trim()}
              >
                {isPending ? 'Registering…' : 'Register project'}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  )
}
