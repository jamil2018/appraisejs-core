'use client'
import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { selectNativeProjectEngineAction } from '@/actions/target-project/target-project-actions'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

export function ChooseNativeEngine({ project }: { project: { id: string; displayName: string } }) {
  const [open, setOpen] = useState(false)
  const [engine, setEngine] = useState<'PLAYWRIGHT' | 'SELENIUM'>('PLAYWRIGHT')
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const { refresh } = useRouter()
  function choose() {
    setError('')
    startTransition(async () => {
      const result = await selectNativeProjectEngineAction({ targetProjectId: project.id, automationFramework: engine })
      if (!result.success) {
        setError(result.message ?? 'Could not choose the engine.')
        return
      }
      setOpen(false)
      refresh()
    })
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>Choose native engine</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Choose a native engine for {project.displayName}</DialogTitle>
          <DialogDescription>
            This sets the engine for newly reviewed test source. Existing saved tests and historical reports stay
            intact. Switching later requires a separate reviewed migration.
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor={'native-engine-' + project.id}>Automation engine</Label>
        <select
          id={'native-engine-' + project.id}
          className="rounded-md border bg-background p-2 text-sm"
          value={engine}
          onChange={e => setEngine(e.target.value as 'PLAYWRIGHT' | 'SELENIUM')}
        >
          <option value="PLAYWRIGHT">Playwright</option>
          <option value="SELENIUM">Selenium WebDriver</option>
        </select>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button disabled={pending} onClick={choose}>
            Set selected engine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
