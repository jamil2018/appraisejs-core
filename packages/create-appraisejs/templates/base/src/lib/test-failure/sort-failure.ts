export type FailureKind = 'BUG' | 'CHANGED_PAGE' | 'FLAKY' | 'ENVIRONMENT' | 'PERMISSION' | 'UNCLEAR'

/** One failed test in plain words. The label is a reading of recorded evidence and never changes a result. */
export type SortedFailure = {
  kind: FailureKind
  /** What the runner saw. */
  happened: string
  /** Why the failure got its label, or what keeps it from getting one. */
  why: string
  next: string
}

/** The same test, unchanged, with the same browser and environment, before the failure being explained. */
export type EarlierRun = 'PASSED' | 'FAILED_SAME_STEP' | 'FAILED_OTHERWISE'

/** The Journey reviewer's own attribution of this exact failure. */
export type ReviewedCause = 'APP' | 'ENVIRONMENT' | 'TEST'

/** The run ended without a usable report because the runner itself failed. */
export const runnerFailure: SortedFailure = {
  kind: 'ENVIRONMENT',
  happened: 'The test runner stopped before it could report results.',
  why: 'The test did not get far enough to check the app.',
  next: 'Open the technical logs to see why it stopped, fix that, then run the tests again.',
}

type Signal = {
  type: 'ENVIRONMENT' | 'PERMISSION' | 'WRONG_RESULT' | 'MISSING' | 'AMBIGUOUS' | 'OTHER'
  happened: string
  next?: string
  /** The step checks a result, so a missing element can itself be the bug. */
  check?: boolean
}

const unreachable =
  /(?:net::ERR_(?:CONNECTION_\w+|NAME_NOT_RESOLVED|ADDRESS_\w+|INTERNET_DISCONNECTED|NETWORK_\w+|PROXY_\w+|TUNNEL_\w+|TIMED_OUT|EMPTY_RESPONSE|CERT_\w+|SSL_\w+)|NS_ERROR_(?:CONNECTION_REFUSED|UNKNOWN_HOST|NET_\w+|OFFLINE|PROXY_\w+)|SSL_ERROR_\w+|SEC_ERROR_\w+|Could not connect to|Could not resolve host)/
const opening =
  /^(?:\w*Error: )*(?:Failed to (?:navigate|reload|go back)|page\.(?:goto|reload|goBack|goForward|waitForURL):)/

/** Quote only short, ordinary text. Structured or credential-like values stay in the recorded error. */
function plain(value: string) {
  return (
    value.trim().length > 0 &&
    value.length <= 120 &&
    /^[\p{L}\p{M}\p{N} .,!?:;()'’$€£%&/–—_-]*$/u.test(value) &&
    !/[\p{L}\p{N}_-]{32}/u.test(value) &&
    !/\b(?:password|secret|token|credential|authorization|bearer)\b/i.test(value)
  )
}

function comparison(message: string): string | null {
  const missing = /^(?:\w*Error: )*Target text did not contain "([^"\r\n]*)"\.$/m.exec(message)
  if (missing)
    return plain(missing[1]!)
      ? `The text on the page did not include “${missing[1]}”.`
      : 'The text on the page was different.'
  const native = /^(?:\w*Error: )*Expected: ([^\r\n]*)\r?\nObserved: ([^\r\n]*)$/.exec(message)
  const chai = /\bexpected '([^'\r\n]*)' to (?:equal|contain|include) '([^'\r\n]*)'/.exec(message)
  const [expected, observed] = native ? [native[1]!, native[2]!] : chai ? [chai[2]!, chai[1]!] : []
  if (expected === undefined || observed === undefined) return null
  return plain(expected) && plain(observed)
    ? `The page showed “${observed}” where the test expects “${expected}”.`
    : 'The page showed something different from what the test expects.'
}

/** A verified Journey run names the approved text that was missing and, when one was clear, the closest text. */
function readMissedText(message: string): Signal | null {
  const match =
    /^(?:\w*Error: )*The (?:exact text "([^"\r\n]*)"|expected text) was not on the page\.(?: The closest text was "([^"\r\n]*)"\.)?(?:\r?\n|$)/.exec(
      message,
    )
  if (!match) return null
  const [, expected, closest] = match
  if (!expected || !plain(expected))
    return { type: 'MISSING', happened: 'The text this test expects was not on the page.', check: true }
  const missing = `The test expects “${expected}”, but the page did not show it.`
  return closest && plain(closest)
    ? { type: 'WRONG_RESULT', happened: `${missing} The closest text was “${closest}”.` }
    : { type: 'MISSING', happened: missing, check: true }
}

const wrongResults: Array<[RegExp, string]> = [
  [
    /^(?:\w*Error: )*Ordered text (?:count )?mismatch\b/,
    'A list on the page had different items or a different order.',
  ],
  [/^(?:\w*Error: )*Browser console or page errors were recorded/, 'The page reported errors while the test ran.'],
  [/^(?:\w*Error: )*Failed browser network activity was recorded/, 'Some of the page’s requests failed.'],
  [/^(?:\w*Error: )*Document has horizontal overflow/, 'The page is wider than the screen.'],
  [/^(?:\w*Error: )*Target has no accessible name/, 'An element has no name for screen readers.'],
  [
    /^(?:\w*Error: )*(?:Expected target to be visible|Persisted result target was not visible)/,
    'Something the test expects to see was hidden.',
  ],
  [/^(?:\w*Error: )*Expected target to be absent or hidden/, 'Something that should be hidden was on the page.'],
  [/\bdoes not have any text content\b/, 'The page showed no text where the test expects some.'],
  [
    /\bAssertionError: |(?:^|: )expected .+ to (?:not )?(?:be|equal|contain|include|have|match)\b/,
    'The page did not match what the test expects.',
  ],
]

function readEnvironment(message: string): Signal | null {
  if (opening.test(message) && unreachable.test(message))
    return {
      type: 'ENVIRONMENT',
      happened: /CERT|SSL|SEC_ERROR/.test(unreachable.exec(message)![0])
        ? 'The browser refused the site’s security certificate.'
        : 'The browser could not reach the site.',
      next: 'Check that the app is running and that the environment’s address is right, then run the test again.',
    }
  if (/Configured environment credential (?:is unavailable|requires)|Missing environment credential/.test(message))
    return {
      type: 'ENVIRONMENT',
      happened: 'The sign-in details for this environment were not available.',
      next: 'Check the environment’s username and password setting, then run the test again.',
    }
  if (/Human verification is required/.test(message))
    return {
      type: 'ENVIRONMENT',
      happened: 'The site asked for proof that a person is using it.',
      next: 'Turn that check off for this environment, or use one that does not have it.',
    }
  if (/Test data unavailable\./.test(message))
    return {
      type: 'ENVIRONMENT',
      happened: 'The site had no record the test could use.',
      next: 'Add suitable data to this environment, then run the test again.',
    }
  return null
}

/** The operation says whether the step checks something. Older messages only hint at it. */
function isCheck(message: string, checkingStep: boolean) {
  const operation = /for operation "([^"]+)"/.exec(message)?.[1]
  if (operation) return /assert/.test(operation)
  return /\bFailed to (?:validate|compare)\b/.test(message) || checkingStep
}

/** A timeout on an element that was found is not a missing element. */
function wasMissing(message: string) {
  if (/must match exactly one element; found 0\./.test(message)) return true
  if (/\bSelector .{1,200}? not found\b/.test(message)) return true
  return (
    /Timeout \d+ms exceeded/.test(message) &&
    /waiting for (?:locator|selector|getBy)/i.test(message) &&
    !/locator resolved to/.test(message)
  )
}

function readMissing(message: string, checkingStep: boolean): Signal | null {
  const check = isCheck(message, checkingStep)
  if (/must match exactly one element; found [1-9]|strict mode violation/.test(message))
    return { type: 'AMBIGUOUS', happened: 'The page had several elements where the test expects one.', check }
  if (!wasMissing(message)) return null
  return {
    type: 'MISSING',
    happened: check
      ? 'What the test checks was not on the page.'
      : 'The test could not find the element it needs to use.',
    check,
  }
}

const permissionRefused =
  /^(?:\w*Error: )*(?:Permission refused\.|Permission not given in time\.|The page stopped waiting before permission)/

function readWrongResult(message: string): Signal | null {
  const happened = wrongResults.find(([pattern]) => pattern.test(message))?.[1]
  return happened ? { type: 'WRONG_RESULT', happened } : null
}

/** Read before anything else: its text comes from the page and can contain anything, including error codes. */
function readCompared(message: string): Signal | null {
  const happened = comparison(message)
  return happened ? { type: 'WRONG_RESULT', happened } : null
}

function describeOther(message: string) {
  if (/approved anonymous browser scope or page state changed/.test(message))
    return 'The page or its requests no longer matched what you approved for this test.'
  if (/Timeout \d+ms exceeded/.test(message)) {
    if (/locator resolved to/.test(message))
      return 'The test found the element but could not use it in time. It may have been covered, disabled or moving.'
    if (opening.test(message)) return 'The page took too long to open.'
  }
  return message ? 'The step stopped with an error.' : 'The step failed without recording a reason.'
}

function readSignal(raw: string | null | undefined, checkingStep: boolean): Signal {
  const message = (raw ?? '').replace(/\u001b\[[0-9;]*m/g, '').trim()
  if (permissionRefused.test(message))
    return {
      type: 'PERMISSION',
      happened: 'The test needed permission to change something and did not get it, so it stopped.',
      next: 'Run the test again and allow the change if you want it made.',
    }
  return (
    readMissedText(message) ??
    readCompared(message) ??
    readEnvironment(message) ??
    readMissing(message, checkingStep) ??
    readWrongResult(message) ?? { type: 'OTHER', happened: describeOther(message) }
  )
}

/** An outage or a refused permission says nothing about the test, so history ignores it. */
export function failedOutsideTheApp(message: string | null | undefined) {
  return ['ENVIRONMENT', 'PERMISSION'].includes(readSignal(message, false).type)
}

/** Newest first. A test that broke and stayed broken is not flaky, whatever its failure rate. */
export function failedAgainAfterPassing<T>(
  outcomes: readonly T[],
  failed: (outcome: T) => boolean,
  passed: (outcome: T) => boolean,
) {
  const latest = outcomes.findIndex(failed)
  const pass = latest < 0 ? -1 : outcomes.findIndex((outcome, index) => index > latest && passed(outcome))
  return pass >= 0 && outcomes.some((outcome, index) => index > pass && failed(outcome))
}

function earlierSummary(earlier: readonly EarlierRun[]) {
  const passed = earlier.filter(run => run === 'PASSED').length
  return `It passed in ${passed} of its last ${earlier.length} runs before this one`
}

const nextStep = (screenshot = false) =>
  screenshot
    ? 'Open the failed step and compare its screenshot and error with the page.'
    : 'Open the page and compare it with what the failed step expects.'

/**
 * Sort one failure. Every label except an environment or permission problem needs an earlier pass of the same
 * unchanged test, or the Journey reviewer's finding. Without either, the cause stays unclear.
 */
export function sortFailure(input: {
  message: string | null | undefined
  checkingStep: boolean
  /** Newest first. */
  earlier: readonly EarlierRun[]
  reviewed?: ReviewedCause | null
  /** Verified Journey runs record no screenshot. */
  screenshot?: boolean
}): SortedFailure {
  const signal = readSignal(input.message, input.checkingStep)
  const { happened } = signal
  const step = nextStep(input.screenshot)
  if (signal.type === 'ENVIRONMENT')
    return {
      kind: 'ENVIRONMENT',
      happened,
      why: runnerFailure.why,
      next: signal.next!,
    }
  if (signal.type === 'PERMISSION')
    return { kind: 'PERMISSION', happened, why: 'Nothing is known to be wrong with the app.', next: signal.next! }

  const { earlier, reviewed } = input
  const passedBefore = earlier.includes('PASSED')
  if (
    failedAgainAfterPassing(
      ['FAILED_SAME_STEP' as const, ...earlier],
      run => run === 'FAILED_SAME_STEP',
      run => run === 'PASSED',
    )
  )
    return {
      kind: 'FLAKY',
      happened,
      why: `The same step has failed, passed and failed again without a change to the test. ${earlierSummary(earlier)}.`,
      next: 'Run it again. If the app was fixed and broke again in between, treat this as a bug instead.',
    }
  if (passedBefore && ((signal.type === 'MISSING' && !signal.check) || signal.type === 'AMBIGUOUS'))
    return {
      kind: 'CHANGED_PAGE',
      happened,
      why: 'The same unchanged test found it before, so the page has probably changed.',
      next: 'Open the page. If the change was intended, update the test. If something is missing by mistake, it is a bug.',
    }
  if (reviewed === 'APP')
    return { kind: 'BUG', happened, why: 'The Journey’s review found a problem in the app.', next: step }
  if (reviewed === 'ENVIRONMENT')
    return {
      kind: 'ENVIRONMENT',
      happened,
      why: 'The Journey’s review found a problem with the environment or its data.',
      next: 'Read the review’s finding, fix the environment, then run the test again.',
    }
  if (reviewed === 'TEST')
    return {
      kind: 'UNCLEAR',
      happened,
      why: 'The Journey’s review points to the test, not the app.',
      next: 'Read the review’s finding before changing the app.',
    }
  if (passedBefore && signal.type === 'WRONG_RESULT')
    return {
      kind: 'BUG',
      happened,
      why: 'The same unchanged test passed before, so the app now behaves differently.',
      next: 'Check the app at this step. If the new behavior is intended, update the test.',
    }
  if (passedBefore && signal.type === 'MISSING')
    return {
      kind: 'UNCLEAR',
      happened,
      why: 'It was there when this test last passed. Either the app stopped showing it, or the page was changed.',
      next: step,
    }
  return {
    kind: 'UNCLEAR',
    happened,
    why: passedBefore
      ? 'The same unchanged test passed before, but the recorded error does not show what changed.'
      : 'This exact test has no earlier pass to compare with, so the app or the test could be wrong.',
    next: step,
  }
}
