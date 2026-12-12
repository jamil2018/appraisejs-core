import type { ElementHandle, Page } from 'playwright'
import { installLocatorPickerOverlay, type LocatorElementPreview } from './injected-picker-script.js'
import type { CompanionPickedLocatorPayload } from './types.js'

function normalizeRoute(value: string): string {
  if (!value) {
    return '/'
  }

  try {
    return new URL(value).pathname || '/'
  } catch {
    return value.startsWith('/') ? value : `/${value}`
  }
}

export async function generatePickedLocatorPayload(
  page: Page,
  elementHandle: ElementHandle,
): Promise<CompanionPickedLocatorPayload> {
  const { selector, strategy, ...elementMetadata } = await elementHandle.evaluate<
    LocatorElementPreview,
    'host-preview'
  >(installLocatorPickerOverlay, 'host-preview')
  const currentUrl = page.url()
  const pageTitle = ((await page.title().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim()

  return {
    selector,
    strategy,
    currentUrl,
    pathname: normalizeRoute(currentUrl),
    pageTitle,
    ...elementMetadata,
  }
}
