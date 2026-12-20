import { describe, expect, it, vi } from 'vitest'
import type { Locator, Page } from 'playwright'

import definitions from './definitions.json'

import {
  browserOperationHandlerDescriptors,
  type BrowserOperationContext,
  executeBrowserOperation,
  listBrowserOperationHandlerRefs,
  OperationExecutionError,
} from './browser-handlers'

function runtime() {
  const locator = {
    click: vi.fn(),
    fill: vi.fn(),
    focus: vi.fn(),
    isVisible: vi.fn().mockResolvedValue(true),
    isChecked: vi.fn().mockResolvedValue(true),
    inputValue: vi.fn().mockResolvedValue('value'),
    textContent: vi.fn().mockResolvedValue('expected text'),
    allTextContents: vi.fn().mockResolvedValue(['Sauce Labs Backpack', 'Sauce Labs Bike Light']),
    evaluate: vi.fn().mockResolvedValue('Accessible name'),
    waitFor: vi.fn(),
    count: vi.fn().mockResolvedValue(1),
    nth: vi.fn(),
  } as unknown as Locator
  vi.mocked(locator.nth).mockReturnValue(locator)
  const page = {
    locator: vi.fn().mockReturnValue(locator),
    goto: vi.fn(),
    url: vi.fn().mockReturnValue('https://example.test/home'),
    reload: vi.fn(),
    keyboard: { press: vi.fn() },
    setViewportSize: vi.fn(),
    waitForLoadState: vi.fn(),
    waitForURL: vi.fn(),
    waitForEvent: vi.fn(),
    waitForTimeout: vi.fn(),
    evaluate: vi.fn().mockResolvedValue(true),
    on: vi.fn(),
    off: vi.fn(),
  } as unknown as Page
  return {
    locator,
    page,
    context: {
      world: { page, browserRuntimeIssuesFor: vi.fn().mockReturnValue([]) },
      inputs: {} as Record<string, unknown>,
      resolveLocator: vi.fn().mockReturnValue(locator),
      resolveSelector: vi.fn().mockReturnValue('[data-reviewed="target"]'),
      baseUrl: 'https://example.test',
    },
  }
}

describe('browser operation handlers', () => {
  it('content-addresses each extracted implementation rather than only the shared adapter', () => {
    expect(browserOperationHandlerDescriptors['browser.click.double.click@1']?.contentHash).not.toBe(
      browserOperationHandlerDescriptors['browser.click.right.click@1']?.contentHash,
    )
  })

  it('exposes one content-addressed handler for every managed browser operation', () => {
    const refs = listBrowserOperationHandlerRefs()
    expect(refs.length).toBeGreaterThanOrEqual(116)
    expect(new Set(refs).size).toBe(refs.length)
    expect(
      Object.values(browserOperationHandlerDescriptors).every(item => /^sha256:[a-f0-9]{64}$/.test(item.contentHash)),
    ).toBe(true)
  })

  it.each([
    [
      'browser.navigation.goto@1',
      { url: '/notes' },
      'goto',
      ['https://example.test/notes', { waitUntil: 'domcontentloaded' }],
    ],
    ['browser.navigation.reload@1', {}, 'reload', undefined],
    ['browser.waits.duration@1', { duration: 2 }, 'waitForTimeout', 2_000],
    ['browser.waits.timeout@1', { timeout: 250 }, 'waitForTimeout', 250],
  ] as const)('executes page primitive %s through the shared registry', async (ref, inputs, method, expected) => {
    const value = runtime()
    value.context.inputs = inputs
    await executeBrowserOperation(ref, value.context)
    const call = value.page[method] as ReturnType<typeof vi.fn>
    if (expected === undefined) expect(call).toHaveBeenCalledWith()
    else if (Array.isArray(expected)) expect(call).toHaveBeenCalledWith(...expected)
    else expect(call).toHaveBeenCalledWith(expected)
  })

  it('navigates to the managed sealed environment base URL without a legacy ENVIRONMENT name', async () => {
    const value = runtime()
    const priorEnvironment = process.env.ENVIRONMENT
    delete process.env.ENVIRONMENT
    try {
      await executeBrowserOperation('browser.navigation.navigate.to.environment.base.url@1', value.context)
      expect(value.page.goto).toHaveBeenCalledWith('https://example.test/', { waitUntil: 'domcontentloaded' })
    } finally {
      if (priorEnvironment === undefined) delete process.env.ENVIRONMENT
      else process.env.ENVIRONMENT = priorEnvironment
    }
  })

  it('executes locator primitives and preserves stable failure codes', async () => {
    const value = runtime()
    value.context.inputs = { target: { id: 'title' }, value: 'Notice' }
    await executeBrowserOperation('browser.forms.fill@1', value.context)
    expect(value.locator.fill).toHaveBeenCalledWith('Notice')

    value.context.inputs = { target: { id: 'title' } }
    await expect(executeBrowserOperation('browser.assertions.hidden@1', value.context)).rejects.toMatchObject({
      code: 'operation_assertion_failed',
    })
  })

  it('evaluates declared collection visibility and wait operations across multiple matches', async () => {
    const value = runtime()
    const members = [{ isVisible: vi.fn().mockResolvedValue(false) }, { isVisible: vi.fn().mockResolvedValue(true) }]
    vi.mocked(value.locator.count).mockResolvedValue(2)
    vi.mocked(value.locator.nth).mockImplementation(index => members[index] as unknown as Locator)
    value.context.inputs = { elementName: { id: 'rows' }, isVisible: true }
    await expect(executeBrowserOperation('browser.assertions.visibility@1', value.context)).resolves.toBeUndefined()
    value.context.inputs = { elementName: { id: 'rows' }, state: 'visible' }
    await expect(
      executeBrowserOperation('browser.synchronization.wait.for.element.state@1', value.context),
    ).resolves.toBeUndefined()
    members[1]!.isVisible.mockResolvedValue(false)
    value.context.inputs = { elementName: { id: 'rows' } }
    await expect(
      executeBrowserOperation('browser.wait.wait.for.element.to.disappear@1', value.context),
    ).resolves.toBeUndefined()
  })

  it('asserts reviewed collection text in exact document order without inventing a selector', async () => {
    const value = runtime()
    value.context.inputs = {
      target: { id: 'inventory-item-names' },
      expectedTexts: ['Sauce Labs Backpack', 'Sauce Labs Bike Light'],
    }

    await expect(executeBrowserOperation('browser.assertions.ordered.texts@1', value.context)).resolves.toBeUndefined()

    expect(value.context.resolveLocator).toHaveBeenCalledWith({ id: 'inventory-item-names' })
    expect(value.locator.allTextContents).toHaveBeenCalledOnce()
    expect(value.locator.count).not.toHaveBeenCalled()
    expect(value.page.locator).not.toHaveBeenCalled()
  })

  it('reports a bounded ordered-text mismatch without sorting collection values', async () => {
    const value = runtime()
    value.context.inputs = {
      target: { id: 'inventory-item-names' },
      expectedTexts: ['Sauce Labs Backpack', 'Sauce Labs Bike Light'],
    }
    vi.mocked(value.locator.allTextContents).mockResolvedValue(['Sauce Labs Bike Light', 'Sauce Labs Backpack'])

    await expect(executeBrowserOperation('browser.assertions.ordered.texts@1', value.context)).rejects.toMatchObject({
      code: 'operation_assertion_failed',
      message: 'Ordered text mismatch at index 0: expected "Sauce Labs Backpack", found "Sauce Labs Bike Light".',
    })
  })

  it('rejects an ordered-text collection length mismatch', async () => {
    const value = runtime()
    value.context.inputs = { target: { id: 'inventory-item-names' }, expectedTexts: ['Sauce Labs Backpack'] }

    await expect(executeBrowserOperation('browser.assertions.ordered.texts@1', value.context)).rejects.toMatchObject({
      code: 'operation_assertion_failed',
      message: 'Ordered text count mismatch: expected 1, found 2.',
    })
  })

  it('waits for an expected route before asserting it', async () => {
    const value = runtime()
    value.context.inputs = { route: '/home' }

    await executeBrowserOperation('browser.navigation.assertion.assert.url.route.equals@1', value.context)

    expect(value.page.waitForURL).toHaveBeenCalledOnce()
    const predicate = vi.mocked(value.page.waitForURL).mock.calls[0]![0] as (url: URL) => boolean
    expect(predicate(new URL('https://example.test/home'))).toBe(true)
    expect(predicate(new URL('https://example.test/login'))).toBe(false)
    expect(value.page.waitForLoadState).toHaveBeenCalledWith('domcontentloaded', { timeout: 15000 })
    expect(value.page.waitForLoadState).not.toHaveBeenCalledWith('networkidle')
  })

  it('denies an absolute navigation outside the sealed target origin before navigation', async () => {
    const value = runtime()
    value.context.inputs = { url: 'https://attacker.test/home' }

    await expect(executeBrowserOperation('browser.navigation.goto@1', value.context)).rejects.toMatchObject({
      code: 'ORIGIN_DENIED',
    })
    expect(value.page.goto).not.toHaveBeenCalled()
  })

  it('denies a cross-origin redirect after navigation', async () => {
    const value = runtime()
    value.context.inputs = { url: '/home' }
    vi.mocked(value.page.url)
      .mockReturnValueOnce('https://example.test/home')
      .mockReturnValue('https://attacker.test/home')

    await expect(executeBrowserOperation('browser.navigation.goto@1', value.context)).rejects.toMatchObject({
      code: 'ORIGIN_DENIED',
    })
  })

  it('denies a same-route assertion on an unsealed origin', async () => {
    const value = runtime()
    value.context.inputs = { route: '/home' }
    vi.mocked(value.page.url).mockReturnValue('https://attacker.test/home')

    await expect(
      executeBrowserOperation('browser.navigation.assertion.assert.url.route.equals@1', value.context),
    ).rejects.toMatchObject({ code: 'ORIGIN_DENIED' })
    expect(value.page.waitForURL).not.toHaveBeenCalled()
  })

  it.each(['', 'about:blank'])('waits through an initial popup URL of %j before switching pages', async initialUrl => {
    const value = runtime()
    value.context.inputs = { elementName: { id: 'open' } }
    const popup = {
      url: vi.fn().mockReturnValueOnce(initialUrl).mockReturnValue('https://example.test/next'),
      waitForLoadState: vi.fn(),
      waitForURL: vi.fn(),
    } as unknown as Page
    vi.mocked(value.page.waitForEvent).mockResolvedValue(popup)

    await executeBrowserOperation('browser.tabs.frames.dialogs.click.and.switch.to.popup@1', value.context)

    expect(popup.waitForURL).toHaveBeenCalledOnce()
    expect(value.context.world.page).toBe(popup)
  })

  it('refuses to switch to a popup outside the sealed target origin', async () => {
    const value = runtime()
    value.context.inputs = { elementName: { id: 'open' } }
    const popup = {
      url: vi.fn().mockReturnValue('https://attacker.test/next'),
      waitForLoadState: vi.fn(),
    } as unknown as Page
    vi.mocked(value.page.waitForEvent).mockResolvedValue(popup)

    await expect(
      executeBrowserOperation('browser.tabs.frames.dialogs.click.and.switch.to.popup@1', value.context),
    ).rejects.toMatchObject({ code: 'ORIGIN_DENIED' })
    expect(value.context.world.page).toBe(value.page)
  })

  it('does not fill a resolved credential before reaching the sealed origin and redacts it from errors', async () => {
    const value = runtime()
    const priorCredential = process.env.APPRAISE_ENV_PASSWORD
    process.env.APPRAISE_ENV_PASSWORD = 'resolved-test-password'
    try {
      value.context.inputs = { target: { id: 'password' }, value: 'resolved-test-password' }
      vi.mocked(value.page.url).mockReturnValue('about:blank')
      await expect(executeBrowserOperation('browser.forms.fill@1', value.context)).rejects.toMatchObject({
        code: 'ORIGIN_DENIED',
      })
      expect(value.locator.fill).not.toHaveBeenCalled()

      vi.mocked(value.page.url).mockReturnValue('https://example.test/login')
      vi.mocked(value.locator.fill).mockRejectedValueOnce(new Error('fill rejected resolved-test-password'))
      await expect(executeBrowserOperation('browser.forms.fill@1', value.context)).rejects.toMatchObject({
        code: 'operation_execution_failed',
        message: expect.not.stringContaining('resolved-test-password'),
      })
    } finally {
      if (priorCredential === undefined) delete process.env.APPRAISE_ENV_PASSWORD
      else process.env.APPRAISE_ENV_PASSWORD = priorCredential
    }
  })

  it('treats a one-character resolved credential as sensitive', async () => {
    const value = runtime()
    const priorCredential = process.env.APPRAISE_ENV_PASSWORD
    process.env.APPRAISE_ENV_PASSWORD = 'x'
    try {
      value.context.inputs = { target: { id: 'password' }, value: 'x' }
      vi.mocked(value.page.url).mockReturnValue('about:blank')
      await expect(executeBrowserOperation('browser.forms.fill@1', value.context)).rejects.toMatchObject({
        code: 'ORIGIN_DENIED',
      })
      expect(value.locator.fill).not.toHaveBeenCalled()
    } finally {
      if (priorCredential === undefined) delete process.env.APPRAISE_ENV_PASSWORD
      else process.env.APPRAISE_ENV_PASSWORD = priorCredential
    }
  })

  it('fills only the runtime-resolved configured credential after sealed-origin validation without retaining it in inputs', async () => {
    const value = runtime()
    const priorCredential = process.env.APPRAISE_ENV_PASSWORD
    process.env.APPRAISE_ENV_PASSWORD = 'resolved-test-password'
    try {
      const definition = definitions.find(item => item.id === 'browser.forms.fill.configured.credential')
      expect(definition).toMatchObject({ credentialSource: 'environment-resolved' })
      expect(definition?.inputs).toEqual([
        expect.objectContaining({ name: 'target', type: 'locator', required: true, cardinality: 'exactlyOne' }),
      ])
      value.context.inputs = { target: { id: 'password' } }
      vi.mocked(value.page.url).mockReturnValue('about:blank')
      await expect(
        executeBrowserOperation('browser.forms.fill.configured.credential@1', value.context),
      ).rejects.toMatchObject({ code: 'ORIGIN_DENIED' })
      expect(value.locator.fill).not.toHaveBeenCalled()

      vi.mocked(value.page.url).mockReturnValue('https://example.test/login')
      await expect(
        executeBrowserOperation('browser.forms.fill.configured.credential@1', value.context),
      ).resolves.toBeUndefined()
      expect(value.locator.fill).toHaveBeenCalledWith('resolved-test-password')
      expect(value.context.inputs).toEqual({ target: { id: 'password' } })

      vi.mocked(value.locator.fill).mockRejectedValueOnce(new Error('fill rejected resolved-test-password'))
      await expect(
        executeBrowserOperation('browser.forms.fill.configured.credential@1', value.context),
      ).rejects.toMatchObject({
        code: 'credential_fill_failed',
        message: expect.not.stringContaining('resolved-test-password'),
      })
    } finally {
      if (priorCredential === undefined) delete process.env.APPRAISE_ENV_PASSWORD
      else process.env.APPRAISE_ENV_PASSWORD = priorCredential
    }
  })

  it('fails closed without a resolved configured credential', async () => {
    const value = runtime()
    const priorCredential = process.env.APPRAISE_ENV_PASSWORD
    delete process.env.APPRAISE_ENV_PASSWORD
    try {
      value.context.inputs = { target: { id: 'password' } }
      vi.mocked(value.page.url).mockReturnValue('https://example.test/login')
      await expect(
        executeBrowserOperation('browser.forms.fill.configured.credential@1', value.context),
      ).rejects.toMatchObject({
        code: 'credential_prerequisite_unavailable',
        message: 'Configured environment credential is unavailable.',
      })
      expect(value.locator.fill).not.toHaveBeenCalled()
    } finally {
      if (priorCredential === undefined) delete process.env.APPRAISE_ENV_PASSWORD
      else process.env.APPRAISE_ENV_PASSWORD = priorCredential
    }
  })

  it.each([
    [0, 'operation_locator_cardinality'],
    [1, undefined],
    [2, 'operation_locator_cardinality'],
  ])('enforces exactly-one locator cardinality for %i live matches', async (matchCount, expectedCode) => {
    const value = runtime()
    value.context.inputs = { target: { id: 'title' }, value: 'Notice' }
    vi.mocked(value.locator.count).mockResolvedValue(matchCount)

    if (expectedCode) {
      await expect(executeBrowserOperation('browser.forms.fill@1', value.context)).rejects.toMatchObject({
        code: expectedCode,
      })
      expect(value.locator.fill).not.toHaveBeenCalled()
      return
    }

    await expect(executeBrowserOperation('browser.forms.fill@1', value.context)).resolves.toBeUndefined()
    expect(value.locator.fill).toHaveBeenCalledWith('Notice')
  })

  it('keeps collection locator operations plural', async () => {
    const value = runtime()
    value.context.inputs = { elementName: { id: 'rows' }, expected: 2 }
    vi.mocked(value.locator.count).mockResolvedValue(2)

    await expect(
      executeBrowserOperation('browser.element.property.assertion.assert.element.count@1', value.context),
    ).resolves.toBeUndefined()
    expect(value.locator.count).toHaveBeenCalledTimes(1)
  })

  it('prefers sealed operation cardinality over the installed registry definition', async () => {
    const value = runtime()
    value.context.inputs = { target: { id: 'title' }, value: 'Notice' }
    ;(value.context as BrowserOperationContext).operationCardinalities = {
      'browser.forms.fill@1': { target: 'collection' },
    }
    vi.mocked(value.locator.count).mockResolvedValue(2)

    await expect(executeBrowserOperation('browser.forms.fill@1', value.context)).resolves.toBeUndefined()
    expect(value.locator.fill).toHaveBeenCalledWith('Notice')
  })

  it('fails closed for unknown or unreviewed operations', async () => {
    const value = runtime()
    await expect(
      executeBrowserOperation('browser.mouse.click@1', value.context, new Set(['browser.navigation.reload@1'])),
    ).rejects.toEqual(expect.objectContaining<Partial<OperationExecutionError>>({ code: 'operation_not_reviewed' }))
    await expect(executeBrowserOperation('browser.unknown@1', value.context)).rejects.toMatchObject({
      code: 'operation_unknown',
    })
  })

  it('adds bounded visible form validation messages to browser operation failures', async () => {
    const value = runtime()
    value.context.inputs = { elementName: { id: 'confirmation' } }
    vi.mocked(value.locator.waitFor).mockRejectedValueOnce(new Error('confirmation timed out'))
    vi.mocked(value.page.evaluate).mockResolvedValueOnce(['Enter a valid card number.'] as never)

    await expect(executeBrowserOperation('browser.wait.wait.for.element@1', value.context)).rejects.toMatchObject({
      code: 'operation_execution_failed',
      message: expect.stringContaining('Visible validation: Enter a valid card number.'),
    })
  })
})

it('fills only the reviewed account fields on an owned login page and refuses ambiguous fields', async () => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    const origin = 'http://127.0.0.1:42718'
    await page.route('**/*', route =>
      route.request().url() === origin + '/login'
        ? route.fulfill({
            contentType: 'text/html',
            body: '<input id="user" autocomplete="username"><input type="password" id="password"><input id="other">',
          })
        : route.abort(),
    )
    await page.goto(origin + '/login')
    vi.stubEnv('APPRAISE_ENV_USERNAME', 'fixture-user')
    vi.stubEnv('APPRAISE_ENV_PASSWORD', 'fixture-password')
    const run = (id: string) =>
      executeBrowserOperation('browser.forms.fill.configured.credential@1', {
        ...runtime().context,
        world: { page },
        baseUrl: origin,
        inputs: { target: { id } },
        resolveLocator: () => page.locator('#' + id),
      })
    await run('user')
    expect(await page.locator('#user').inputValue()).toBe('fixture-user')
    expect(await page.locator('#password').inputValue()).toBe('')
    await run('password')
    expect(await page.locator('#password').inputValue()).toBe('fixture-password')
    await expect(run('other')).rejects.toMatchObject({ code: 'credential_fill_failed' })
    expect(await page.locator('#other').inputValue()).toBe('')
  } finally {
    vi.unstubAllEnvs()
    await browser.close()
  }
}, 20000)
