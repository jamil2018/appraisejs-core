import type { InlineLocatorSaveResult } from '@/app/(base)/locators/create/create-locator-workspace-helpers'
import { useCallback, useMemo, useState } from 'react'

export type StepInvocationResources = {
  savedNodes?: import('@/types/diagram/diagram').NodeOrderMap
  locators: Array<{ id: string; name: string; locatorGroupId: string | null }>
  locatorGroups: Array<{ id: string; name: string; route: string; moduleId: string }>
  environments: Array<{ id: string; name: string }>
  modules: Array<{ id: string; name: string; parentId: string | null }>
  nativeFixtureProjectId?: string
  onInlineLocatorSave?: (result: InlineLocatorSaveResult) => void
}

type StepInvocationResourceInputs = Omit<StepInvocationResources, 'onInlineLocatorSave'>

function mergeResourceRows<T extends { id: string }>(saved: T[], changed: T[]) {
  const rows = new Map(saved.map(row => [row.id, row]))
  for (const row of changed) rows.set(row.id, row)
  return [...rows.values()]
}

export function useStepInvocationResources({
  locators,
  locatorGroups,
  environments,
  modules,
  nativeFixtureProjectId,
}: StepInvocationResourceInputs): StepInvocationResources {
  const [inlineLocators, setInlineLocators] = useState<StepInvocationResources['locators']>([])
  const [inlineLocatorGroups, setInlineLocatorGroups] = useState<StepInvocationResources['locatorGroups']>([])
  const onInlineLocatorSave = useCallback((result: InlineLocatorSaveResult) => {
    const locator = { id: result.locatorId, name: result.locatorName, locatorGroupId: result.locatorGroupId }
    const locatorGroup = {
      id: result.locatorGroupId,
      name: result.locatorGroupName,
      route: result.route,
      moduleId: result.moduleId,
    }
    setInlineLocators(current => mergeResourceRows(current, [locator]))
    setInlineLocatorGroups(current => mergeResourceRows(current, [locatorGroup]))
  }, [])

  return useMemo(
    () => ({
      locators: mergeResourceRows(locators, inlineLocators),
      locatorGroups: mergeResourceRows(locatorGroups, inlineLocatorGroups),
      environments,
      modules,
      nativeFixtureProjectId,
      onInlineLocatorSave,
    }),
    [
      environments,
      inlineLocatorGroups,
      inlineLocators,
      locatorGroups,
      locators,
      modules,
      nativeFixtureProjectId,
      onInlineLocatorSave,
    ],
  )
}
