import type { NativeTarget } from './compiler'

export const pageCapabilities = [
  { id: 'browser.assertions.no-horizontal-overflow', parameters: [], compilerVersion: '3' },
] as const
export const viewportWidthExpectation = 'The document fits within its viewport width.'

// The legacy Playwright browser context starts at 1280 × 720. Apply the same CSS viewport
// before navigation so resize listeners and first-paint responsive markup see the same dimensions.
export const seleniumPageViewportSetup =
  "await driver.sendAndGetDevToolsCommand('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })"

export function emitPageStep(id: string, inputs: Record<string, unknown>, target: NativeTarget) {
  if (id !== pageCapabilities[0].id) return undefined
  if (Object.keys(inputs).length) throw new Error('No-horizontal-overflow accepts no inputs.')
  const predicate = 'document.documentElement.scrollWidth <= document.documentElement.clientWidth'
  const read =
    target === 'playwright' ? `page.evaluate(() => ${predicate})` : `driver.executeScript('return ${predicate}')`
  return `const fits = await ${read}
    return { status: fits ? 'PASSED' : 'FAILED', expected: ${JSON.stringify(viewportWidthExpectation)}, observed: fits ? 'The document width fit within the viewport.' : 'The document width exceeded the viewport.' }`
}
