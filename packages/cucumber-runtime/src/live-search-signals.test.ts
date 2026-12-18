import { expect, it } from 'vitest'
import { liveSearchSignals, type ObserverNode, type Sample } from './verified-document'
const node = (ref: string, name: string, region: 'header' | 'main' = 'main', role = 'heading'): ObserverNode => ({
  ref,
  name,
  region,
  role,
  parent: null,
  enabled: true,
  locator: 'html > ' + ref,
})
const base = (tree: ObserverNode[]): Sample => ({
  tree,
  complete: true,
  access: false,
  limitations: [],
  matches: false,
  hiddenMatches: false,
  visibleResultCount: 0,
  resultSignals: [],
  emptySignals: [],
  fields: [],
  interactions: [],
  links: [],
  documentId: 'doc',
})
it('accepts a new header suggestion while the same title remains in main', () => {
  const title = 'Maple Shelf',
    card = node('card', title),
    suggestion = node('suggestion', title, 'header', 'item'),
    button = { ...node('button', title, 'header', 'button'), parent: suggestion.ref },
    label = { ...node('label', title, 'header', 'text'), parent: button.ref }
  const before = base([card]),
    after = base([card, suggestion, button, label])
  expect(liveSearchSignals(before, after, title, 'header', false)).toEqual([suggestion])
  expect(liveSearchSignals(before, base([card]), title, 'header', false)).toEqual([])
  expect(liveSearchSignals(base([]), base([card]), title, 'header', false)).toEqual([])
  expect(
    liveSearchSignals(
      before,
      base([card, suggestion, button, label, node('second', title, 'header', 'item')]),
      title,
      'header',
      false,
    ),
  ).toEqual([])
})
it('accepts one new header empty message while unchanged main cards remain', () => {
  const card = node('card', 'Maple Shelf'),
    message = node('message', 'No matching posts found', 'header', 'status')
  const before = base([card]),
    after = { ...base([card, message]), matches: true, visibleResultCount: 1 }
  expect(liveSearchSignals(before, after, message.name, 'header', true)).toEqual([message])
  expect(liveSearchSignals(before, { ...after, tree: [card] }, message.name, 'header', true)).toEqual([])
  expect(
    liveSearchSignals(
      before,
      { ...after, tree: [...after.tree, node('suggestion', 'A result', 'header', 'item')] },
      message.name,
      'header',
      true,
    ),
  ).toEqual([])
  expect(liveSearchSignals(before, { ...after, documentId: 'new' }, message.name, 'header', true)).toEqual([])
})

it('rejects a new heading unrelated to any search result', () => {
  const notice = node('notice', 'Maple Shelf', 'header', 'heading')
  expect(liveSearchSignals(base([]), base([notice]), notice.name, 'header', false)).toEqual([])
  expect(liveSearchSignals(base([]), base([{ ...notice, region: 'main' }]), notice.name, 'main', false)).toEqual([])
})
