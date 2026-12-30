'use client'

import { useState, type ComponentProps } from 'react'
import { useSearchParams } from 'next/navigation'

import { StepDefinitionDraftEditor } from '../step-definition-draft-editor'

/**
 * Keeps the editor open when its first save puts the draft in the address, and starts it again for any other address,
 * such as "Create action" chosen while a draft is open here.
 */
export function CreateActionEditor(props: Omit<ComponentProps<typeof StepDefinitionDraftEditor>, 'onCreated'>) {
  const params = useSearchParams()
  const address = params.get('draft') ?? params.get('offer')
  const [session, setSession] = useState({ address, created: null as string | null, run: 0 })
  if (address !== session.address) {
    const saved = address !== null && address === session.created
    setSession({ address, created: null, run: saved ? session.run : session.run + 1 })
  }
  return (
    <StepDefinitionDraftEditor
      key={session.run}
      {...props}
      onCreated={created => {
        setSession(current => ({ ...current, created }))
        const next = new URLSearchParams({ draft: created })
        const project = props.proposal?.scope.projectId ?? params.get('project')
        if (project) next.set('project', project)
        // Going to the draft's own page would load it again and lose a try that is running.
        window.history.replaceState(null, '', `/actions/create?${next.toString()}`)
      }}
    />
  )
}
