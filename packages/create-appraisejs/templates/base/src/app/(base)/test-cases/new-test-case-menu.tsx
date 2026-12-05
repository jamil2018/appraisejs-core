import { ChevronDown, Plus } from 'lucide-react'
import Link from 'next/link'
import { scenarioDraftHref } from '@/lib/authoring-location'
import { withProjectScope } from '@/lib/project-scope'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export function NewTestCaseMenu({ projectId }: { projectId: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" className="shrink-0 rounded-xl" />}>
        <Plus data-icon="inline-start" aria-hidden="true" />
        New test case
        <ChevronDown data-icon="inline-end" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuItem render={<Link href={scenarioDraftHref(projectId, 'new')} />} nativeButton={false}>
            Guided scenario draft
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<Link href={withProjectScope('/test-cases/create', projectId)} />}
            nativeButton={false}
          >
            Manual test case
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
