import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'

export type JourneyStartRequest = {
  input: {
    draftId: string
    expectedVersion: number
    expectedDraftHash: string
    requirementHash: string
    templateVersionId?: string
    browserGrant: AnalysisBrowserGrant
    autonomy: JourneyAutonomy
  }
  /** Where the person can change the brief. */
  editHref: string
}

const storageKey = (draftId: string) => `appraise:journey-start:${draftId}`
const requests = new Map<string, JourneyStartRequest>()

/**
 * Hands the exact confirmed brief from the form to the Journey view. It stays in this tab and out of
 * the address, so opening a link can never start a Journey or choose its autonomy.
 */
export function saveJourneyStart(request: JourneyStartRequest) {
  requests.set(request.input.draftId, request)
  try {
    sessionStorage.setItem(storageKey(request.input.draftId), JSON.stringify(request))
  } catch {
    /* Without browser storage, only a reload loses the request. */
  }
}

export function readJourneyStart(draftId: string): JourneyStartRequest | undefined {
  const request = requests.get(draftId)
  if (request) return request
  try {
    return JSON.parse(sessionStorage.getItem(storageKey(draftId)) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}

export function clearJourneyStart(draftId: string) {
  requests.delete(draftId)
  try {
    sessionStorage.removeItem(storageKey(draftId))
  } catch {
    /* Nothing was stored. */
  }
}
