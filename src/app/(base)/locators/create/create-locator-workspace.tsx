'use client'

import { useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { StatusBadge } from '@/components/ui/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import { ExternalLink, Loader2, Save, Target } from 'lucide-react'
import { normalizeRoute } from '@/lib/locator-picker/suggestions'
import type { PickedLocatorPayload } from '@/types/locator-picker'
import type { CreateLocatorWorkspaceProps } from './create-locator-workspace-helpers'
import {
  formatStatus,
  getLocatorSourceType,
  getLocatorWorkspaceResolutionMode,
  statusTone,
} from './create-locator-workspace-helpers'
import { useLocatorWorkspace } from './use-locator-workspace'

function PickedLocatorObservation({ pickedLocator }: { pickedLocator: PickedLocatorPayload }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <ExternalLink className="size-4" />
        Picked from page
      </div>
      <div className="min-w-0 space-y-2 break-words text-sm text-muted-foreground">
        <div className="break-all">{pickedLocator.selector}</div>
        <div>
          {pickedLocator.tagName}
          {pickedLocator.accessibleName ? ` • ${pickedLocator.accessibleName}` : ''}
        </div>
        <div className="break-all">{pickedLocator.currentUrl}</div>
        {pickedLocator.matchCount === 1 && pickedLocator.checkedAt ? (
          <div>
            Verified as one live match at {pickedLocator.checkedAt} on{' '}
            <span className="break-all">{pickedLocator.checkedUrl}</span>. Runtime rechecks this cardinality before
            acting.
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default function CreateLocatorWorkspace({
  environments,
  locatorGroups,
  modules,
  mode = 'create',
  displayMode = 'page',
  locatorId,
  expectedUpdatedAt,
  projectId,
  returnToChat,
  authoringReturn,
  initialValues,
  onSaveSuccess,
  onClose,
}: CreateLocatorWorkspaceProps) {
  const {
    isModifyMode,
    session,
    state,
    isStarting,
    isSaving,
    isReturning,
    setSourceType,
    setEnvironmentId,
    setUrl,
    setLocatorName,
    setSelector,
    setResolutionMode,
    setExistingLocatorGroupId,
    setNewLocatorGroupName,
    setRoute,
    setModuleId,
    handleStart,
    handleCancel,
    handleSave,
    handleReturnToChat,
    canLaunch,
    canSave,
  } = useLocatorWorkspace({
    environments,
    locatorGroups,
    modules,
    mode,
    displayMode,
    locatorId,
    expectedUpdatedAt,
    projectId,
    returnToChat,
    authoringReturn,
    initialValues,
    onSaveSuccess,
    onClose,
  })

  const [nameEdited, setNameEdited] = useState(false)
  const [selectorEdited, setSelectorEdited] = useState(false)
  const missingName = nameEdited && !state.locatorName.trim()
  const missingSelector = selectorEdited && !state.selector.trim()
  const operationPending = isStarting || isSaving || isReturning

  return (
    <div className="min-w-0 space-y-4">
      {returnToChat && (
        <Button type="button" variant="link" className="px-0" disabled={operationPending} onClick={handleReturnToChat}>
          Return to chat
        </Button>
      )}
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader className="p-4">
            <CardTitle>Launch Chromium Picker</CardTitle>
            <CardDescription>
              Start a Chromium window from an environment or direct URL. The companion injects its own floating picker
              panel into that browser, so no extension is required. Use this to repick the selector while editing or to
              capture a new one from scratch.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-4 p-4 pt-0">
            <RadioGroup
              value={state.sourceType}
              onValueChange={value => setSourceType(getLocatorSourceType(value))}
              className="grid gap-3"
            >
              <label
                htmlFor="source-environment"
                className="flex items-center gap-3 rounded-lg border p-3 has-[[data-checked]]:border-selection-border has-[[data-checked]]:bg-selection-surface"
              >
                <RadioGroupItem value="environment" id="source-environment" disabled={environments.length === 0} />
                <div>
                  <div className="font-medium">Saved environment</div>
                  <div className="text-sm text-muted-foreground">Launch from an existing base URL.</div>
                </div>
              </label>
              <label
                htmlFor="source-url"
                className="flex items-center gap-3 rounded-lg border p-3 has-[[data-checked]]:border-selection-border has-[[data-checked]]:bg-selection-surface"
              >
                <RadioGroupItem value="url" id="source-url" />
                <div>
                  <div className="font-medium">Direct URL</div>
                  <div className="text-sm text-muted-foreground">Open any reachable page directly in Chromium.</div>
                </div>
              </label>
            </RadioGroup>

            {state.sourceType === 'environment' ? (
              <div className="min-w-0 space-y-2">
                <Label htmlFor="picker-environment">Environment</Label>
                <Select
                  items={environments.map(item => ({ value: item.id, label: item.name }))}
                  value={state.environmentId || null}
                  onValueChange={setEnvironmentId}
                >
                  <SelectTrigger id="picker-environment">
                    <SelectValue placeholder="Select an environment" />
                  </SelectTrigger>
                  <SelectContent isEmpty={environments.length === 0}>
                    {environments.map(environment => (
                      <SelectItem key={environment.id} value={environment.id}>
                        {environment.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="min-w-0 space-y-2">
                <Label htmlFor="picker-url">URL</Label>
                <Input
                  id="picker-url"
                  value={state.url}
                  onChange={event => setUrl(event.target.value)}
                  placeholder="https://example.com/login"
                />
              </div>
            )}

            <Button
              type="button"
              onClick={handleStart}
              disabled={operationPending || !canLaunch || session?.status === 'ready'}
              className="w-full"
            >
              {isStarting ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Target className="mr-2 size-4" />}
              Launch Chromium
            </Button>
            {session && !['closed', 'error', 'picked'].includes(session.status) ? (
              <Button
                type="button"
                variant="outline"
                disabled={operationPending}
                onClick={handleCancel}
                className="w-full"
              >
                Cancel picker
              </Button>
            ) : null}

            <Alert>
              <AlertTitle>Inside Chromium</AlertTitle>
              <AlertDescription>
                Use the Appraise picker panel in the page itself: start picking, hover to inspect, click one element,
                then confirm Use selector. The final selector returns here automatically.
              </AlertDescription>
            </Alert>

            {session ? (
              <>
                <Separator />
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">Session</div>
                      <div className="min-w-0 break-all text-xs text-muted-foreground">
                        {session.launchSource.environmentName ?? session.launchSource.url}
                      </div>
                      {session.companionPid ? (
                        <div className="text-[11px] text-muted-foreground">PID {session.companionPid}</div>
                      ) : null}
                    </div>
                    <StatusBadge tone={statusTone(session.status)} label={formatStatus(session.status)} />
                  </div>

                  <div className="space-y-2 text-sm">
                    <div className="font-medium">Current page</div>
                    <div className="break-all text-muted-foreground">
                      {session.currentUrl || session.launchSource.url}
                    </div>
                    <div className="break-words text-muted-foreground">
                      {session.pageTitle ||
                        (session.status === 'starting' || session.status === 'ready'
                          ? 'Waiting for page metadata'
                          : 'Page title unavailable')}
                    </div>
                  </div>

                  {session.error ? (
                    <Alert variant="destructive">
                      <AlertTitle>Picker error</AlertTitle>
                      <AlertDescription>{session.error}</AlertDescription>
                    </Alert>
                  ) : null}
                </div>
              </>
            ) : null}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="p-4">
            <CardTitle>{isModifyMode ? 'Update Locator' : 'Finalize Locator'}</CardTitle>
            <CardDescription>
              Manual selector entry still works. When a picker result arrives, Appraise fills in the selector and route
              defaults for you.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-4 p-4 pt-0">
            {session?.pickedLocator ? (
              <PickedLocatorObservation pickedLocator={session.pickedLocator} />
            ) : session?.status === 'closed' ? (
              <Alert>
                <AlertTitle>No target picked</AlertTitle>
                <AlertDescription>
                  The picker closed without a selector. Launch it again or enter a selector manually.
                </AlertDescription>
              </Alert>
            ) : (
              <Alert role="status">
                <AlertTitle>
                  {session?.status === 'ready' || session?.status === 'starting'
                    ? 'Waiting for a picked selector'
                    : 'Manual selector'}
                </AlertTitle>
                <AlertDescription>
                  {session?.status === 'error' && 'Retry the picker or enter a selector below. '}
                  Appraise checks how many elements match a manual or file-backed selector when the test runs.
                </AlertDescription>
              </Alert>
            )}

            <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-4">
              <div className="min-w-0 space-y-2">
                <Label htmlFor="locator-name">Locator Name</Label>
                <Input
                  id="locator-name"
                  value={state.locatorName}
                  aria-invalid={missingName}
                  aria-describedby={missingName ? 'locator-name-error' : undefined}
                  onChange={event => {
                    setNameEdited(true)
                    setLocatorName(event.target.value)
                  }}
                  placeholder="Enter locator name"
                />
                {missingName && (
                  <p id="locator-name-error" role="alert" className="text-sm text-destructive">
                    Locator name is required.
                  </p>
                )}
              </div>

              <div className="min-w-0 space-y-2">
                <div className="text-sm font-medium">Group Resolution</div>
                <RadioGroup
                  value={state.resolutionMode}
                  onValueChange={value => setResolutionMode(getLocatorWorkspaceResolutionMode(value))}
                  className="grid gap-3"
                >
                  <label
                    htmlFor="group-existing"
                    className="flex items-center gap-3 rounded-lg border p-3 has-[[data-checked]]:border-selection-border has-[[data-checked]]:bg-selection-surface"
                  >
                    <RadioGroupItem value="existing" id="group-existing" />
                    <div>
                      <div className="font-medium">Use existing group</div>
                      <div className="text-sm text-muted-foreground">Attach the locator to a saved route group.</div>
                    </div>
                  </label>
                  <label
                    htmlFor="group-create"
                    className="flex items-center gap-3 rounded-lg border p-3 has-[[data-checked]]:border-selection-border has-[[data-checked]]:bg-selection-surface"
                  >
                    <RadioGroupItem value="create" id="group-create" />
                    <div>
                      <div className="font-medium">Create new group</div>
                      <div className="text-sm text-muted-foreground">Create and sync a new locator group on save.</div>
                    </div>
                  </label>
                </RadioGroup>
              </div>
            </div>

            <div className="min-w-0 space-y-2">
              <Label htmlFor="locator-selector">Selector</Label>
              <Textarea
                id="locator-selector"
                value={state.selector}
                aria-invalid={missingSelector}
                aria-describedby={missingSelector ? 'locator-selector-error' : undefined}
                onChange={event => {
                  setSelectorEdited(true)
                  setSelector(event.target.value)
                }}
                placeholder="Playwright selector or XPath"
                className="min-h-28"
              />
              {missingSelector && (
                <p id="locator-selector-error" role="alert" className="text-sm text-destructive">
                  Selector is required.
                </p>
              )}
            </div>

            {state.resolutionMode === 'existing' ? (
              <div className="min-w-0 space-y-2">
                <Label htmlFor="existing-locator-group">Locator Group</Label>
                <Select
                  items={locatorGroups.map(item => ({ value: item.id, label: item.name }))}
                  value={state.existingLocatorGroupId || null}
                  onValueChange={setExistingLocatorGroupId}
                >
                  <SelectTrigger id="existing-locator-group">
                    <SelectValue placeholder="Select a locator group" />
                  </SelectTrigger>
                  <SelectContent isEmpty={locatorGroups.length === 0}>
                    {locatorGroups.map(locatorGroup => (
                      <SelectItem key={locatorGroup.id} value={locatorGroup.id}>
                        {locatorGroup.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-4">
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="new-group-name">Locator Group Name</Label>
                  <Input
                    id="new-group-name"
                    value={state.newLocatorGroupName}
                    onChange={event => setNewLocatorGroupName(event.target.value)}
                    placeholder="Enter group name"
                  />
                </div>

                <div className="min-w-0 space-y-2">
                  <Label htmlFor="new-group-route">Route</Label>
                  <Input
                    id="new-group-route"
                    value={state.route}
                    onChange={event => setRoute(normalizeRoute(event.target.value))}
                    placeholder="/account/settings"
                  />
                </div>

                <div className="min-w-0 space-y-2">
                  <Label htmlFor="new-group-module">Module</Label>
                  <Select
                    items={modules.map(item => ({ value: item.id, label: item.name }))}
                    value={state.moduleId || null}
                    onValueChange={setModuleId}
                  >
                    <SelectTrigger id="new-group-module">
                      <SelectValue placeholder="Select a module" />
                    </SelectTrigger>
                    <SelectContent isEmpty={modules.length === 0}>
                      {modules.map(module => (
                        <SelectItem key={module.id} value={module.id}>
                          {module.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            <div className="flex justify-end border-t border-border pt-4">
              <Button type="button" onClick={handleSave} disabled={!canSave || operationPending}>
                {isSaving ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Save className="mr-2 size-4" />}
                {isModifyMode ? 'Update Locator' : 'Save Locator'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
