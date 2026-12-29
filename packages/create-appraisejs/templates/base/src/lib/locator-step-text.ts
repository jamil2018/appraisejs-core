type NamedLocator = { id: string; name: string; locatorGroupId?: string | null; groupName?: string | null }

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * What to call each locator in step text, keyed by ID. Saved steps keep the ID so that a rename never changes a test.
 * Locators that share a name also get their group's name. Any that still read the same keep their ID.
 */
export function locatorStepNames(
  locators: readonly NamedLocator[],
  groups: ReadonlyArray<{ id: string; name: string }> = [],
): ReadonlyMap<string, string> {
  const groupNames = new Map(groups.map(group => [group.id, group.name]))
  const plain = locators.map(({ id, name, locatorGroupId, groupName }) => ({
    id,
    name: oneLine(name),
    group: oneLine(groupName ?? groupNames.get(locatorGroupId ?? '') ?? ''),
  }))
  const uses = countBy(plain.map(({ name }) => name))
  const labels = plain.map(({ id, name, group }) => ({
    id,
    label: uses.get(name)! > 1 && group ? `${name} (${group})` : name,
  }))
  const labelUses = countBy(labels.map(({ label }) => label))
  return new Map(labels.flatMap(({ id, label }) => (label && labelUses.get(label) === 1 ? [[id, label]] : [])))
}

function countBy(values: string[]) {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

/** Shows locator names where the saved text has their IDs. */
export function nameLocatorsInText(text: string, names: ReadonlyMap<string, string>): string {
  return names.size ? text.replace(/[\w-]+/g, word => names.get(word) ?? word) : text
}
