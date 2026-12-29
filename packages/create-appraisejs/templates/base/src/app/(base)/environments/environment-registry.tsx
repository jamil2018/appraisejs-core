'use client'

import { ExternalLink } from 'lucide-react'
import { useMemo, useState } from 'react'

import { deleteEnvironmentAction } from '@/actions/environments/environment-actions'
import { CollectionEmpty } from '@/components/data-state/collection-layout'
import TableActions from '@/components/table/table-actions'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { EntityCount, EntitySearchInput, entityToolbarClass } from '@/components/data-state/entity-screen'
import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import DeletePrompt from '@/components/user-prompt/delete-prompt'
import { toast } from '@/hooks/use-toast'
import { withProjectScope } from '@/lib/project-scope'
import { formatDateTime } from '@/lib/utils'
import { identityProviderOriginsFromDiscoveryAuthTransitPolicy } from '@/lib/quality-journey/discovery-auth-transit-display'

import type { EnvironmentTableRow } from './environment-helpers'

type EnvironmentRegistryProps = {
  environments: EnvironmentTableRow[]
  projectId?: string
  createHref?: string
}

function includesQuery(environment: EnvironmentTableRow, query: string) {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return true

  return [
    environment.name,
    environment.baseUrl,
    environment.expectedPageTitle,
    environment.apiBaseUrl,
    environment.username,
  ].some(value => value?.toLowerCase().includes(normalizedQuery))
}

export default function EnvironmentRegistry({ environments, projectId, createHref }: EnvironmentRegistryProps) {
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const filteredEnvironments = useMemo(
    () => environments.filter(environment => includesQuery(environment, query)),
    [environments, query],
  )
  const selected = new Set(selectedIds)
  const selectedNames = environments.filter(item => selected.has(item.id)).map(item => item.name)
  const hiddenCount = selected.size - filteredEnvironments.filter(item => selected.has(item.id)).length
  const filteredIds = filteredEnvironments.map(environment => environment.id)
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every(id => selectedIds.includes(id))

  const toggleEnvironment = (id: string, selected: boolean) => {
    setSelectedIds(current => (selected ? [...new Set([...current, id])] : current.filter(value => value !== id)))
  }

  const toggleAllFiltered = (selected: boolean) => {
    setSelectedIds(current =>
      selected ? [...new Set([...current, ...filteredIds])] : current.filter(id => !filteredIds.includes(id)),
    )
  }

  const deleteSelected = async () => {
    if (selectedIds.length === 0) return false

    const response = await deleteEnvironmentAction(selectedIds)
    if (response.status !== 200) {
      toast({
        title: 'Unable to delete environments',
        description: response.error || response.message,
        variant: 'destructive',
      })
      return false
    }

    toast({ title: selectedIds.length === 1 ? 'Environment deleted' : 'Environments deleted' })
    setSelectedIds([])
    return true
  }

  return (
    <section aria-labelledby="environment-registry-title" className="flex min-w-0 flex-col gap-3">
      <h2 id="environment-registry-title" className="sr-only">
        Environment registry
      </h2>
      <div className={entityToolbarClass}>
        <EntitySearchInput
          aria-label="Search environments"
          value={query}
          maxLength={120}
          onChange={event => setQuery(event.target.value)}
          placeholder="Search environments"
        />
        <EntityCount count={filteredEnvironments.length} singular="environment" />
        {filteredIds.length > 0 && (
          <label
            htmlFor="environment-select-visible"
            className="flex h-9 cursor-pointer items-center gap-2 text-xs font-medium text-muted-foreground"
          >
            <Checkbox
              id="environment-select-visible"
              checked={allFilteredSelected}
              onCheckedChange={value => toggleAllFiltered(Boolean(value))}
              aria-label="Select all visible environments"
            />
            Select visible
          </label>
        )}
        {selectedIds.length > 0 && (
          <DeletePrompt
            dialogTitle="Delete environments"
            dialogDescription={
              hiddenCount
                ? `${hiddenCount} selected outside the current search.`
                : 'This removes the selected runtime configurations.'
            }
            confirmationText={`Delete ${selectedIds.length} selected environment${selectedIds.length === 1 ? '' : 's'}? ${selectedNames.join(', ')}`}
            deleteHandler={deleteSelected}
            triggerLabel="Delete selected environments"
          />
        )}
      </div>

      {filteredEnvironments.length > 0 ? (
        <div className="divide-y divide-border rounded-xl border border-border bg-card/40">
          {filteredEnvironments.map(environment => {
            const modify = `/environments/modify/${environment.id}`
            const environmentHref = projectId ? withProjectScope(modify, projectId) : modify
            const details = [
              ['Expected page title', environment.expectedPageTitle || 'Automatic target identity'],
              ['API endpoint', environment.apiBaseUrl || 'Not configured'],
              [
                'Discovery sign-in origins',
                identityProviderOriginsFromDiscoveryAuthTransitPolicy(environment.discoveryAuthTransitPolicyJson).join(
                  ', ',
                ) || 'None authorized',
              ],
              ['Access profile', environment.username || 'No username'],
              ['Created', formatDateTime(environment.createdAt)],
              ['Updated', formatDateTime(environment.updatedAt)],
            ]
            return (
              <article
                key={environment.id}
                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 p-3"
              >
                <Checkbox
                  className="mt-1.5"
                  checked={selectedIds.includes(environment.id)}
                  onCheckedChange={value => toggleEnvironment(environment.id, Boolean(value))}
                  aria-label={`Select ${environment.name}`}
                />
                <div className="min-w-0">
                  <h3 className="break-words text-sm font-semibold">{environment.name}</h3>
                  <Button
                    nativeButton={false}
                    variant="ghost"
                    size="sm"
                    className="-ml-2 max-w-full justify-start px-2"
                    render={<a href={environment.baseUrl} target="_blank" rel="noreferrer" />}
                    aria-label={`Open ${environment.name} base URL: ${environment.baseUrl}`}
                  >
                    <span className="truncate font-mono" title={environment.baseUrl}>
                      {environment.baseUrl}
                    </span>
                    <ExternalLink aria-hidden="true" />
                  </Button>
                </div>
                <TableActions
                  rowName={environment.name}
                  modifyLink={environmentHref}
                  deleteHandler={() => deleteEnvironmentAction([environment.id])}
                  editActionText="Edit environment"
                  deleteActionText="Delete environment"
                  deleteSubject="environment"
                />
                <EvidenceDisclosure title="Configuration details" compact className="col-span-full sm:col-start-2">
                  <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                    {details.map(([label, value]) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd className="break-words">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </EvidenceDisclosure>
              </article>
            )
          })}
        </div>
      ) : (
        <CollectionEmpty
          title={query.trim() ? 'No matching environments' : 'No environments yet'}
          description={
            query.trim() ? 'Try a different name, endpoint, or username.' : 'Register a target for test runs.'
          }
        >
          {query.trim() ? (
            <Button type="button" variant="outline" onClick={() => setQuery('')}>
              Clear filters
            </Button>
          ) : createHref ? (
            <Button variant="outline" nativeButton={false} render={<a href={createHref} />}>
              New environment
            </Button>
          ) : null}
        </CollectionEmpty>
      )}
    </section>
  )
}
