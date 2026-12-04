import type { CompilerVersion } from './capabilities'
import type { NativeTarget } from './compiler'

const text = 'browser.assertions.text'
const contains = 'browser.assertions.text-contains'
const equals = 'browser.text.assertion.assert.element.equals.text'
const attribute = 'browser.element.property.assertion.assert.element.attribute'
const className = 'browser.element.property.assertion.assert.element.class'
const cssProperty = 'browser.element.property.assertion.assert.element.css.property'
const value = 'browser.assertions.value'
export const emptyElement = 'browser.element.state.assertion.assert.element.empty'
export const focusedElement = 'browser.element.state.assertion.assert.element.focused'
export const checkedElement = 'browser.assertions.checked'
const visibleElement = 'browser.assertions.visible'
const hiddenElement = 'browser.assertions.hidden'
export const enabledElement = 'browser.element.state.assertion.assert.element.enabled'
export const editableElement = 'browser.element.state.assertion.assert.element.editable'
const directEditableTags = ['input', 'textarea', 'select']
const nativeEnabledTags = ['button', 'input', 'select', 'textarea', 'option', 'optgroup']
const customEnabledTags = ['div', 'span']
const enabledRoles = ['button', 'checkbox', 'radio', 'switch']
const enabledInputTypes = [
  'text',
  'search',
  'email',
  'tel',
  'url',
  'number',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
]

export function supportsEnabledSelector(selector: string) {
  return (
    /^[.#]/.test(selector) ||
    nativeEnabledTags.includes(selector) ||
    customEnabledTags.includes(selector) ||
    selector.includes('-')
  )
}

export function supportsEditableSelector(selector: string) {
  return /^[.#]/.test(selector) || directEditableTags.includes(selector)
}

export const strictLocatorCapabilities = [
  {
    id: contains,
    parameters: ['elementName', 'shouldContain', 'elementText'],
    locator: 'elementName',
    compilerVersion: '4',
  },
  {
    id: equals,
    parameters: ['elementName', 'shouldEqual', 'elementText'],
    locator: 'elementName',
    compilerVersion: '4',
  },
  { id: attribute, parameters: ['elementName', 'attribute', 'expected'], locator: 'elementName', compilerVersion: '4' },
  {
    id: className,
    parameters: ['elementName', 'shouldHave', 'className'],
    locator: 'elementName',
    compilerVersion: '4',
  },
  {
    id: cssProperty,
    parameters: ['elementName', 'property', 'expected'],
    locator: 'elementName',
    compilerVersion: '4',
  },
  { id: value, parameters: ['target', 'value'], locator: 'target', compilerVersion: '5' },
  { id: emptyElement, parameters: ['elementName', 'expected'], locator: 'elementName', compilerVersion: '5' },
  { id: focusedElement, parameters: ['elementName', 'expected'], locator: 'elementName', compilerVersion: '6' },
  { id: checkedElement, parameters: ['target', 'checked'], locator: 'target', compilerVersion: '7' },
  { id: visibleElement, parameters: ['target'], locator: 'target', compilerVersion: '7' },
  {
    id: hiddenElement,
    parameters: ['target'],
    locator: 'target',
    locatorCardinality: 'collection',
    compilerVersion: '8',
  },
  { id: enabledElement, parameters: ['elementName', 'expected'], locator: 'elementName', compilerVersion: '9' },
  { id: editableElement, parameters: ['elementName', 'expected'], locator: 'elementName', compilerVersion: '10' },
] as const

function assertion(id: string, inputs: Record<string, unknown>) {
  switch (id) {
    case text:
      return { kind: 'text', relation: 'containment', expected: inputs.text }
    case contains:
      return {
        kind: 'contains',
        relation: inputs.shouldContain ? 'containment' : 'exclusion',
        expected: inputs.elementText,
      }
    case equals:
      return {
        kind: 'equals',
        relation: inputs.shouldEqual ? 'text equality' : 'text inequality',
        expected: inputs.elementText,
      }
    case attribute:
      return { kind: 'attribute', relation: 'attribute equality', expected: inputs.expected }
    case className:
      return {
        kind: 'class',
        relation: inputs.shouldHave ? 'class membership' : 'class exclusion',
        expected: inputs.className,
      }
    case cssProperty:
      return { kind: 'style', relation: 'computed style equality', expected: inputs.expected }
    case value:
      return { kind: 'value', relation: 'input value equality', expected: inputs.value }
    case emptyElement:
      return {
        kind: 'empty',
        relation: 'emptiness',
        expected: inputs.expected === true ? 'Empty' : inputs.expected === false ? 'Not empty' : undefined,
      }
    case focusedElement:
      return {
        kind: 'focus',
        relation: 'focus state',
        expected: inputs.expected === true ? 'Focused' : inputs.expected === false ? 'Not focused' : undefined,
      }
    case checkedElement:
      return {
        kind: 'checked',
        relation: 'checked state',
        expected: inputs.checked === true ? 'Checked' : inputs.checked === false ? 'Unchecked' : undefined,
      }
    case visibleElement:
      return { kind: 'visible', relation: 'visibility', expected: 'Visible' }
    case hiddenElement:
      return { kind: 'hidden', relation: 'hidden or absent', expected: 'Hidden or absent' }
    case enabledElement:
      return {
        kind: 'enabled',
        relation: 'enabled state',
        expected: inputs.expected === true ? 'Enabled' : inputs.expected === false ? 'Disabled' : undefined,
      }
    case editableElement:
      return {
        kind: 'editable',
        relation: 'editable state',
        expected: inputs.expected === true ? 'Editable' : inputs.expected === false ? 'Not editable' : undefined,
      }
    default:
      return undefined
  }
}

export function strictLocatorExpectation(id: string, inputs: Record<string, unknown>) {
  const operation = assertion(id, inputs)
  if (!operation) return undefined
  if (typeof operation.expected !== 'string' || operation.expected.length > 2000)
    throw new Error('The locator assertion requires a reviewed literal expectation.')
  return operation.expected
}

/** Inspect in one browser task. A reactive rerender cannot change the element between counting and reading it. */
export function strictLocatorRuntime(target: NativeTarget, version: CompilerVersion): string {
  const evaluate = target === 'playwright' ? 'page.evaluate' : 'driver.executeScript'
  // Include only the cases emitted by the sealed compiler version.
  const formCases = ['5', '6', '7', '8', '9', '10'].includes(version)
    ? `
        case 'value':
        case 'empty': {
          const isControl = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement
          if (kind === 'value') {
            // An indirect label match would read a second, unbound target.
            if (!isControl) return 'unsupported-control'
            return target.value === input.value
          }
          const content = isControl ? target.value : (target.textContent ?? '')
          return (content.length === 0) === input.expected
        }`
    : ''
  const focusCase = ['6', '7', '8', '9', '10'].includes(version)
    ? `
        case 'focus':
          return (target === document.activeElement) === input.expected`
    : ''
  const allowAbsence = ['8', '9', '10'].includes(version)
  const controlCases =
    version === '7' || allowAbsence
      ? `
        case 'checked':
          if (!(target instanceof HTMLInputElement) || !['checkbox', 'radio'].includes(target.type)) return 'unsupported-binary-control'
          return target.checked === input.checked
        case 'visible':${allowAbsence ? "\n        case 'hidden':" : ''} {
          // Chromium's Playwright visibility predicate uses rendered box dimensions,
          // including direct child boxes or text ranges for display:contents.
          function hasVisibleBox(element) {
            const style = getComputedStyle(element)
            if (style.display === 'contents') {
              for (const child of element.childNodes) {
                if (child.nodeType === Node.ELEMENT_NODE && hasVisibleBox(child)) return true
                if (child.nodeType === Node.TEXT_NODE) {
                  const range = child.ownerDocument.createRange()
                  range.selectNode(child)
                  const box = range.getBoundingClientRect()
                  if (box.width > 0 && box.height > 0) return true
                }
              }
              return false
            }
            if (!Element.prototype.checkVisibility.call(element) || style.visibility !== 'visible') return false
            const box = element.getBoundingClientRect()
            return box.width > 0 && box.height > 0
          }
          return ${allowAbsence ? "kind === 'hidden' ? (hasVisibleBox(target) ? false : 'hidden') : hasVisibleBox(target)" : 'hasVisibleBox(target)'}
        }`
      : ''
  const editable = version === '10'
  const editableGuard = editable
    ? `
          if (kind === 'editable' && (!${JSON.stringify(directEditableTags)}.includes(tag) || role !== null)) return unsupported`
    : ''
  const readonlyCheck = editable
    ? `
          if (kind === 'editable' && target.hasAttribute('readonly')) return input.expected === false`
    : ''
  const enabledCase =
    version === '9' || editable
      ? `
        ${editable ? "case 'editable':\n        " : ''}case 'enabled': {
          const unsupported = 'unsupported-enabled-control'
          if (!(target instanceof HTMLElement) || target.isContentEditable) return unsupported
          const tag = target.localName
          const native = ${JSON.stringify(nativeEnabledTags)}.includes(tag)
          const custom = ${JSON.stringify(customEnabledTags)}.includes(tag) || tag.includes('-')
          const role = target.getAttribute('role')${editableGuard}
          if (!native && !custom) return unsupported
          if ((role !== null || !native) && !${JSON.stringify(enabledRoles)}.includes(role)) return unsupported
          if (tag === 'input' && !${JSON.stringify(enabledInputTypes)}.includes(target.type)) return unsupported${readonlyCheck}
          // Legacy can retarget enabled checks to an ancestor or a label's associated control.
          if (!target.matches('input, textarea, select')) {
            const anchor = target.closest('button, [role=button], [role=checkbox], [role=radio]')
            if (anchor && anchor !== target) return unsupported
            if (!anchor && target.closest('label')?.control) return unsupported
          }
          if (native) {
            const fieldset = target.closest('fieldset[disabled]')
            const legend = fieldset?.querySelector(':scope > legend')
            if (target.hasAttribute('disabled') || (tag === 'option' && target.closest('optgroup[disabled]')) ||
                (fieldset && !legend?.contains(target))) return input.expected === false
          }
          // The nearest valid ARIA state wins, including across an open shadow host.
          for (let element = target; element; element = element.parentElement ?? element.getRootNode().host) {
            const disabled = element.getAttribute('aria-disabled')?.toLowerCase()
            if (disabled === 'true' || disabled === 'false') return (disabled === 'false') === input.expected
          }
          return input.expected === true
        }`
      : ''
  return `async function compareStrictLocator(kind, input) {
    return ${evaluate}(function ([kind, input, origin]) {
      if (location.origin !== origin) throw new Error('scope')
      const selector = input.target ?? input.elementName
      const roots = [document]
      let target
      // Simple Playwright CSS locators search the document and all descendant open shadow roots.
      for (let i = 0; i < roots.length; i++) {
        const root = roots[i]
        const matches = root.querySelectorAll(selector)
        if (matches.length > 1 || (target && matches.length > 0)) return 'cardinality'
        if (matches.length === 1) target = matches[0]
        for (const element of root.querySelectorAll('*')) {
          if (element.shadowRoot) roots.push(element.shadowRoot)
        }
      }
      if (!target) return ${allowAbsence ? "kind === 'hidden' ? 'absent' : 'cardinality'" : "'cardinality'"}
      switch (kind) {
        case 'text':
          return (target.textContent ?? '').includes(input.text)
        case 'contains':
        case 'equals': {
          const value = target.textContent
          if (!value) return 'empty-text'
          return kind === 'contains' ? value.includes(input.elementText) === input.shouldContain : (value === input.elementText) === input.shouldEqual
        }
        case 'attribute':
          return (target.getAttribute(input.attribute) ?? '') === input.expected
        case 'class':
          return (target.getAttribute('class') ?? '').split(/\\s+/).includes(input.className) === input.shouldHave
        case 'style':
          return getComputedStyle(target).getPropertyValue(input.property) === input.expected${formCases}${focusCase}${controlCases}${enabledCase}
        default: throw new Error('Unknown locator assertion')
      }
    }, [kind, input, new URL(baseUrl).origin])
  }`
}

export function emitStrictLocatorStep(id: string, inputs: Record<string, unknown>) {
  const operation = assertion(id, inputs)
  if (!operation) return undefined
  const { kind, relation, expected } = operation
  if (kind === 'hidden')
    return `const expected = ${JSON.stringify(expected)}
    const outcome = await compareStrictLocator('hidden', ${JSON.stringify(inputs)})
    if (outcome === 'absent') return {status:'PASSED', expected, observed:'No element matched the approved selector.'}
    if (outcome === 'hidden') return {status:'PASSED', expected, observed:'The matched target was hidden.'}
    if (outcome === false) return {status:'FAILED', expected, observed:'The matched target was visible.'}
    return {status:'ERROR', expected, observed:'The selector matched more than one element.'}`
  const controlError =
    kind === 'value'
      ? `
    if (outcome === 'unsupported-control') return {status:'ERROR', expected, observed:'The selector did not resolve directly to an HTML input, textarea, or select.'}`
      : kind === 'checked'
        ? `
    if (outcome === 'unsupported-binary-control') return {status:'ERROR', expected, observed:'The selector did not resolve directly to an HTML checkbox or radio input.'}`
        : kind === 'enabled'
          ? `
    if (outcome === 'unsupported-enabled-control') return {status:'ERROR', expected, observed:'The matched element is outside the qualified direct enabled-state controls.'}`
          : kind === 'editable'
            ? `
    if (outcome === 'unsupported-enabled-control') return {status:'ERROR', expected, observed:'The matched element is outside the qualified direct editable-state controls.'}`
            : ''
  return `const expected = ${JSON.stringify(expected)}
    const outcome = await compareStrictLocator(${JSON.stringify(kind)}, ${JSON.stringify(inputs)})
    if (outcome === 'cardinality') return {status:'ERROR', expected, observed:'The selector did not resolve to exactly one element.'}
    if (outcome === 'empty-text') return {status:'FAILED', expected, observed:'The target had no text content for the approved assertion.'}${controlError}
    return {status:outcome ? 'PASSED' : 'FAILED', expected, observed:outcome ? 'The target satisfied the approved ${relation} check.' : 'The target did not satisfy the approved ${relation} check.'}`
}
