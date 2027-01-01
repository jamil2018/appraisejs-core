import { describe, expect, it } from 'vitest'
import {
  parseSeleniumNativeResult,
  parseSeleniumBrowserLifecycle,
  parseSeleniumNativePolicyEvidence,
  parseSeleniumNativeArtifactEvidence,
  seleniumNativeReporter,
} from './selenium-result'
import { execFile } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const expectedCases = [{ caseId: 'a', stepIds: ['one', 'two'] }]
const passed = { caseId: 'a', stepId: 'one', status: 'passed', durationMs: 1 }
const report = (cases: unknown[], outcome: 'passed' | 'failed' | 'skipped') => ({
  version: 1,
  engine: 'selenium',
  cases,
  invalid: [],
  summary: {
    success: outcome !== 'failed',
    counts: {
      tests: 1,
      passed: outcome === 'passed' ? 1 : 0,
      failed: outcome === 'failed' ? 1 : 0,
      skipped: outcome === 'skipped' ? 1 : 0,
      cancelled: 0,
      todo: 0,
    },
  },
})
const parse = (value: unknown, exitCode: number | null = 0) =>
  parseSeleniumNativeResult({ reportText: JSON.stringify(value), exitCode, expectedCases })

describe('native Selenium report', () => {
  it('preserves only exact actual managed policy evidence; ordinary exports have none', () => {
    const validCase = { caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }
    const policy = {
      caseId: 'a',
      scope: 'http-loopback-get-head-v1',
      continuedReadRequests: 2,
      proxiedReadAttempts: 2,
      unscopedWireDenials: 3,
    }
    const evidence = (value: unknown) =>
      parseSeleniumNativePolicyEvidence({ reportText: JSON.stringify(value), exitCode: 0, expectedCases })
    expect(evidence(report([validCase], 'passed'))).toEqual([{ caseId: 'a', policy: null }])
    expect(evidence(report([{ ...validCase, policy }], 'passed'))).toEqual([{ caseId: 'a', policy }])
    const tlsPolicy = { ...policy, scope: 'https-loopback-get-head-v1', tlsTrustHash: 'sha256:' + 'a'.repeat(64) }
    expect(evidence(report([{ ...validCase, policy: tlsPolicy }], 'passed'))).toEqual([
      { caseId: 'a', policy: tlsPolicy },
    ])
    for (const invalid of [
      { ...tlsPolicy, tlsTrustHash: undefined },
      { ...tlsPolicy, tlsTrustHash: 'unverified' },
      { ...tlsPolicy, scope: 'http-loopback-get-head-v1' },
    ])
      expect(() => evidence(report([{ ...validCase, policy: invalid }], 'passed'))).toThrow()

    expect(() => evidence(report([{ ...validCase, policy: { ...policy, caseId: 'foreign' } }], 'passed'))).toThrow(
      /identity/,
    )
    const noReadPolicy = { ...policy, continuedReadRequests: 0, proxiedReadAttempts: 0 }
    expect(evidence(report([{ ...validCase, policy: noReadPolicy }], 'passed'))).toEqual([
      { caseId: 'a', policy: noReadPolicy },
    ])
    expect(() =>
      evidence(report([{ ...validCase, policy: { ...policy, continuedReadRequests: -1 } }], 'passed')),
    ).toThrow()
    expect(() => evidence(report([{ ...validCase, outcome: 'skipped', steps: [], policy }], 'skipped'))).toThrow(
      /contradictory policy/,
    )
  })

  it('requires the admitted HTTPS trust digest on each native product verdict', () => {
    const validCase = { caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }
    const expectedHttpsTrustHash = 'sha256:' + 'a'.repeat(64)
    const policy = {
      caseId: 'a',
      scope: 'https-loopback-get-head-v1',
      continuedReadRequests: 1,
      proxiedReadAttempts: 1,
      unscopedWireDenials: 0,
      tlsTrustHash: expectedHttpsTrustHash,
    }
    const input = (candidate: unknown) => ({
      reportText: JSON.stringify(report([{ ...validCase, policy: candidate }], 'passed')),
      exitCode: 0,
      expectedCases,
      expectedHttpsTrustHash,
    })
    expect(parseSeleniumNativeResult(input(policy)).cases[0].status).toBe('passed')
    expect(parseSeleniumNativePolicyEvidence(input(policy))[0].policy).toEqual(policy)
    for (const invalid of [
      undefined,
      { ...policy, tlsTrustHash: 'sha256:' + 'b'.repeat(64) },
      { ...policy, scope: 'http-loopback-get-head-v1', tlsTrustHash: undefined },
    ]) {
      expect(() => parseSeleniumNativeResult(input(invalid))).toThrow(/admitted trust/)
      expect(() => parseSeleniumNativePolicyEvidence(input(invalid))).toThrow(/admitted trust/)
    }
    const failed = {
      ...validCase,
      outcome: 'failed',
      steps: [passed, { ...passed, stepId: 'two', status: 'failed', error: 'wrong' }],
      error: 'Step two failed: wrong',
    }
    expect(() =>
      parseSeleniumNativeResult({
        ...input(undefined),
        reportText: JSON.stringify(report([failed], 'failed')),
        exitCode: 1,
      }),
    ).toThrow(/admitted trust/)
    expect(
      parseSeleniumNativeResult({
        ...input(undefined),
        reportText: JSON.stringify(report([{ ...failed, error: 'Browser failed' }], 'failed')),
        exitCode: 1,
      }).cases[0].status,
    ).toBe('error')
  })

  it('requires exact opaque one-use native permission IDs and counters', () => {
    const validCase = { caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }
    const id = '2b71c42c-bbd4-4e7c-9fe1-f04ce29a38c2'
    const policy = {
      caseId: 'a',
      scope: 'http-loopback-per-request-v1',
      continuedReadRequests: 1,
      proxiedReadAttempts: 1,
      unscopedWireDenials: 0,
      permissionMode: 'per-request-v1',
      permissionRequests: 1,
      permissionApprovals: 1,
      permissionConsumes: 1,
      permissionViolations: 0,
      permissionRequestIds: [id],
      permissionConsumedIds: [id],
    }
    const evidence = (candidate: unknown) =>
      parseSeleniumNativePolicyEvidence({
        reportText: JSON.stringify(report([{ ...validCase, policy: candidate }], 'passed')),
        exitCode: 0,
        expectedCases,
      })
    expect(evidence(policy)[0].policy).toEqual(policy)
    const tlsPolicy = { ...policy, scope: 'https-loopback-per-request-v1', tlsTrustHash: 'sha256:' + 'b'.repeat(64) }
    expect(evidence(tlsPolicy)[0].policy).toEqual(tlsPolicy)
    expect(() => evidence({ ...tlsPolicy, tlsTrustHash: undefined })).toThrow()
    expect(() => evidence({ ...tlsPolicy, permissionConsumedIds: [] })).toThrow()
    expect(() => evidence({ ...tlsPolicy, scope: 'http-loopback-per-request-v1' })).toThrow()

    for (const changes of [
      { permissionConsumedIds: [] },
      { permissionConsumedIds: ['ca12b83f-431a-4b90-ada3-bd0995ae8703'] },
      { permissionRequests: 2 },
      { permissionViolations: 1 },
      { permissionRequestIds: ['secret'], permissionConsumedIds: ['secret'] },
      {
        permissionRequests: 2,
        permissionApprovals: 2,
        permissionConsumes: 2,
        permissionRequestIds: [id, id],
        permissionConsumedIds: [id, id],
      },
    ])
      expect(() => evidence({ ...policy, ...changes })).toThrow()
  })

  it('binds HTTPS credential evidence to strict engine-owned TLS and separate exact credential/auth receipts', () => {
    const validCase = { caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }
    const expectedHttpsTrustHash = 'sha256:' + 'c'.repeat(64)
    const id = '2b71c42c-bbd4-4e7c-9fe1-f04ce29a38c2',
      grant = 'ca12b83f-431a-4b90-ada3-bd0995ae8703'
    const dom = {
      caseId: 'a',
      scope: 'https-loopback-credential-dom-v1',
      tlsTrustHash: expectedHttpsTrustHash,
      continuedReadRequests: 1,
      proxiedReadAttempts: 1,
      unscopedWireDenials: 0,
      credentialMode: 'brokered-https-loopback-v1',
      credentialFillCount: 2,
      credentialRequestId: id,
    }
    const auth = {
      ...dom,
      scope: 'https-loopback-credential-auth-v1',
      permissionMode: 'per-request-v1',
      permissionRequests: 1,
      permissionApprovals: 1,
      permissionConsumes: 1,
      permissionViolations: 0,
      permissionRequestIds: [grant],
      permissionConsumedIds: [grant],
    }
    const evidence = (policy: unknown) =>
      parseSeleniumNativePolicyEvidence({
        reportText: JSON.stringify(report([{ ...validCase, policy }], 'passed')),
        exitCode: 0,
        expectedCases,
        expectedHttpsTrustHash,
      })
    expect(evidence(dom)[0].policy).toEqual(dom)
    expect(evidence(auth)[0].policy).toEqual(auth)
    for (const invalid of [
      { ...dom, credentialMode: 'brokered-http-loopback-v1' },
      { ...dom, tlsTrustHash: undefined },
      { ...auth, credentialFillCount: 1 },
      { ...auth, permissionConsumedIds: [id] },
      { ...auth, scope: dom.scope },
      { ...auth, tlsTrustHash: 'sha256:' + 'd'.repeat(64) },
    ])
      expect(() => evidence(invalid)).toThrow()
  })

  it('does not confuse verified Node HTTPS fulfillment with native browser TLS relay evidence', () => {
    const validCase = { caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }
    const expectedDirectHttpsTrustHash = 'sha256:' + 'e'.repeat(64)
    const read = {
      caseId: 'a',
      scope: 'https-direct-authorized-read-v1',
      mutationAllowed: false,
      continuedReadRequests: 0,
      continuedMutationRequests: 0,
      proxiedReadAttempts: 0,
      proxiedMutationAttempts: 0,
      deniedRequests: 0,
      unscopedWireDenials: 2,
      directTrustHash: expectedDirectHttpsTrustHash,
      directTrustMode: 'custom-public-ca',
      directAuthorizedReadRequests: 2,
      directAuthorizedMutationRequests: 0,
      directUpstreamReadAttempts: 2,
      directUpstreamMutationAttempts: 0,
      directFulfilledResponses: 2,
      directResponseBytes: 123,
      directDroppedCookieResponses: 0,
      tlsVerifiedRequests: 2,
      tlsRejectedRequests: 0,
    }
    const evidence = (policy: unknown) =>
      parseSeleniumNativePolicyEvidence({
        reportText: JSON.stringify(report([{ ...validCase, policy }], 'passed')),
        exitCode: 0,
        expectedCases,
        expectedDirectHttpsTrustHash,
      })
    expect(evidence(read)[0].policy).toEqual(read)
    const id = '2b71c42c-bbd4-4e7c-9fe1-f04ce29a38c2'
    const write = {
      ...read,
      scope: 'https-direct-authorized-per-request-v1',
      mutationAllowed: true,
      directAuthorizedMutationRequests: 1,
      directUpstreamMutationAttempts: 1,
      directFulfilledResponses: 3,
      tlsVerifiedRequests: 3,
      permissionMode: 'per-request-v1',
      permissionRequests: 1,
      permissionApprovals: 1,
      permissionConsumes: 1,
      permissionViolations: 0,
      permissionRequestIds: [id],
      permissionConsumedIds: [id],
    }
    expect(evidence(write)[0].policy).toEqual(write)
    const session = {
      ...read,
      scope: 'https-direct-session-authorized-read-v1',
      directSessionPolicy: 'ephemeral-exact-origin-cookie-v1',
      directSessionAcceptedCookies: 1,
      directSessionCookieRequests: 1,
      directSessionStrippedCookieResponses: 1,
      directSessionRejectedCookies: 0,
    }
    const admittedSession = (policy: unknown, expected: 'ephemeral-exact-origin-cookie-v1' | null) =>
      parseSeleniumNativePolicyEvidence({
        reportText: JSON.stringify(report([{ ...validCase, policy }], 'passed')),
        exitCode: 0,
        expectedCases,
        expectedDirectHttpsTrustHash,
        expectedDirectHttpsSessionPolicy: expected,
      })
    expect(admittedSession(session, 'ephemeral-exact-origin-cookie-v1')[0].policy).toEqual(session)
    expect(admittedSession(read, null)[0].policy).toEqual(read)
    expect(() => admittedSession(session, null)).toThrow()
    expect(() => admittedSession(read, 'ephemeral-exact-origin-cookie-v1')).toThrow()
    const sessionWrite = {
      ...write,
      scope: 'https-direct-session-authorized-per-request-v1',
      directSessionPolicy: session.directSessionPolicy,
      directSessionAcceptedCookies: 1,
      directSessionCookieRequests: 2,
      directSessionStrippedCookieResponses: 1,
      directSessionRejectedCookies: 0,
    }
    expect(admittedSession(sessionWrite, 'ephemeral-exact-origin-cookie-v1')[0].policy).toEqual(sessionWrite)
    for (const altered of [
      { ...session, directSessionCookieRequests: 2 },
      { ...session, directSessionAcceptedCookies: 0 },
      { ...session, directSessionStrippedCookieResponses: 0 },
      { ...session, directSessionRejectedCookies: 1 },
      { ...session, scope: read.scope },
      { ...sessionWrite, permissionConsumedIds: [] },
      { ...session, rawCookie: 'no credential bytes in receipt' },
    ])
      expect(() => admittedSession(altered, 'ephemeral-exact-origin-cookie-v1')).toThrow()
    for (const altered of [
      undefined,
      { ...read, directTrustHash: 'sha256:' + 'f'.repeat(64) },
      { ...read, continuedReadRequests: 1 },
      { ...read, tlsVerifiedRequests: 1 },
      { ...read, directFulfilledResponses: 1 },
      { ...read, directDroppedCookieResponses: 1 },
      { ...write, permissionConsumedIds: [] },
      {
        caseId: 'a',
        scope: 'https-loopback-get-head-v1',
        tlsTrustHash: expectedDirectHttpsTrustHash,
        continuedReadRequests: 2,
        proxiedReadAttempts: 2,
        unscopedWireDenials: 0,
      },
    ])
      expect(() => evidence(altered)).toThrow()
  })

  it('validates exact owned artifact metadata, producer membership and partial failed-case receipts', () => {
    const id = '2b71c42c-bbd4-4e7c-9fe1-f04ce29a38c2'
    const receipt = {
      caseId: 'a',
      stepId: 'one',
      artifactId: id,
      kind: 'download',
      relativePath: 'native-artifacts-Abc123/' + id + '/fixture.txt',
      fileName: 'fixture.txt',
      size: 3,
      sha256: 'sha256:' + 'a'.repeat(64),
    }
    const validCase = {
      caseId: 'a',
      outcome: 'passed',
      steps: [passed, { ...passed, stepId: 'two' }],
      artifacts: [receipt],
    }
    const expectedArtifactSteps = [{ caseId: 'a', stepId: 'one', kind: 'download' as const }]
    const evidence = (
      cases: unknown[],
      expected: Array<{ caseId: string; stepId: string; kind: 'screenshot' | 'download' }> = expectedArtifactSteps,
    ) =>
      parseSeleniumNativeArtifactEvidence({
        reportText: JSON.stringify(report(cases, 'passed')),
        exitCode: 0,
        expectedCases,
        expectedArtifactSteps: expected,
      })
    expect(evidence([validCase])).toEqual([{ caseId: 'a', artifacts: [receipt] }])
    expect(() => evidence([{ ...validCase, artifacts: [] }])).toThrow(/Missing/)
    expect(() => evidence([validCase], [])).toThrow(/Unexpected/)
    expect(() => evidence([validCase], [{ caseId: 'a', stepId: 'one', kind: 'screenshot' }])).toThrow()
    expect(() => evidence([{ ...validCase, artifacts: [receipt, receipt] }])).toThrow()
    for (const changed of [
      { caseId: 'foreign' },
      { stepId: 'foreign' },
      { stepId: 'two' },
      { artifactId: 'not-uuid' },
      { relativePath: '/tmp/fixture.txt' },
      { relativePath: 'native-artifacts-Abc123/' + id + '/../fixture.txt' },
      { fileName: 'CON', relativePath: 'native-artifacts-Abc123/' + id + '/CON' },
      { sha256: 'a'.repeat(64) },
      { size: 16 * 1024 * 1024 + 1 },
      { rawContents: 'secret' },
    ])
      expect(() => evidence([{ ...validCase, artifacts: [{ ...receipt, ...changed }] }])).toThrow()
    const failedCase = {
      ...validCase,
      outcome: 'failed',
      error: 'Step two failed: mismatch',
      steps: [passed, { ...passed, stepId: 'two', status: 'failed', error: 'mismatch' }],
    }
    const failedInput = {
      reportText: JSON.stringify(report([failedCase], 'failed')),
      exitCode: 1,
      expectedCases,
      expectedArtifactSteps: [...expectedArtifactSteps, { caseId: 'a', stepId: 'two', kind: 'screenshot' as const }],
    }
    expect(parseSeleniumNativeArtifactEvidence(failedInput)).toEqual([{ caseId: 'a', artifacts: [receipt] }])
    const forged = { ...receipt, stepId: 'two' }
    expect(() =>
      parseSeleniumNativeArtifactEvidence({
        ...failedInput,
        reportText: JSON.stringify(report([{ ...failedCase, artifacts: [forged] }], 'failed')),
      }),
    ).toThrow()
  })

  it('preserves exact pass and assertion failure with skipped successors', () => {
    expect(
      parse(report([{ caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }], 'passed'))
        .cases[0],
    ).toMatchObject({
      status: 'passed',
      steps: [
        { stepId: 'one', status: 'passed', durationMs: 1 },
        { stepId: 'two', status: 'passed' },
      ],
    })
    expect(
      parse(
        report(
          [
            {
              caseId: 'a',
              outcome: 'failed',
              error: 'Step one failed: mismatch',
              steps: [{ ...passed, status: 'failed', error: 'mismatch' }],
            },
          ],
          'failed',
        ),
        1,
      ).cases[0],
    ).toMatchObject({
      status: 'failed',
      steps: [
        { stepId: 'one', status: 'failed', error: 'mismatch' },
        { stepId: 'two', status: 'skipped' },
      ],
    })
  })
  it('distinguishes infrastructure setup/step failure and native test skip', () => {
    expect(
      parse(report([{ caseId: 'a', outcome: 'failed', error: 'browser launch failed', steps: [] }], 'failed'), 1)
        .cases[0],
    ).toMatchObject({ status: 'error', steps: [{ status: 'skipped' }, { status: 'skipped' }] })
    expect(
      parse(
        report(
          [
            {
              caseId: 'a',
              outcome: 'failed',
              error: 'Step one failed: unavailable',
              steps: [{ ...passed, status: 'error', error: 'unavailable' }],
            },
          ],
          'failed',
        ),
        1,
      ).cases[0],
    ).toMatchObject({ status: 'error', steps: [{ status: 'error' }, { status: 'skipped' }] })
    expect(parse(report([{ caseId: 'a', outcome: 'skipped', steps: [] }], 'skipped')).cases[0]).toMatchObject({
      status: 'skipped',
      steps: [{ status: 'skipped' }, { status: 'skipped' }],
    })
  })
  it('fails closed for missing, foreign, duplicate, reordered, impossible terminal or summary evidence', () => {
    const validCase = { caseId: 'a', outcome: 'passed', steps: [passed, { ...passed, stepId: 'two' }] }
    const invalid = [
      report([], 'passed'),
      report([{ ...validCase, caseId: 'b' }], 'passed'),
      report([{ ...validCase, steps: [passed] }], 'passed'),
      report([{ ...validCase, steps: [passed, passed] }], 'passed'),
      report([{ ...validCase, steps: [{ ...passed, stepId: 'two' }, passed] }], 'passed'),
      report(
        [
          {
            ...validCase,
            steps: [
              { ...passed, caseId: 'b' },
              { ...passed, stepId: 'two' },
            ],
          },
        ],
        'passed',
      ),
      report([{ caseId: 'a', outcome: 'failed', error: 'Step one failed: lost evidence', steps: [] }], 'failed'),
      { ...report([validCase], 'passed'), invalid: ['foreign test'] },
      report([validCase, validCase], 'passed'),
    ]
    for (const r of invalid) expect(() => parse(r)).toThrow()
    expect(() => parse(report([validCase], 'passed'), 1)).toThrow(/summary\/exit/)
    expect(() => parse(report([validCase], 'passed'), null)).toThrow(/summary\/exit/)
  })
  it('consumes an actual node:test runner reporter stream without a browser', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'appraise-selenium-reporter-'))
    try {
      await writeFile(path.join(dir, 'reporter.cjs'), seleniumNativeReporter)
      await writeFile(
        path.join(dir, 'native.test.cjs'),
        `const {test}=require('node:test')\ntest('a: real native runner',t=>{t.diagnostic('APPRAISE_SELENIUM_STEP '+JSON.stringify(${JSON.stringify(passed)}));t.diagnostic('APPRAISE_SELENIUM_STEP '+JSON.stringify(${JSON.stringify({ ...passed, stepId: 'two' })}));})\n`,
      )
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--test', '--test-reporter=./reporter.cjs', 'native.test.cjs'],
        { cwd: dir },
      )
      expect(parseSeleniumNativeResult({ reportText: stdout, exitCode: 0, expectedCases }).cases[0]?.status).toBe(
        'passed',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('collects a real multi-file native failure and native skip without fabricating successor steps', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'appraise-selenium-reporter-'))
    const fail = { ...passed, status: 'failed', error: 'mismatch' }
    try {
      await writeFile(path.join(dir, 'reporter.cjs'), seleniumNativeReporter)
      await writeFile(
        path.join(dir, 'first.test.cjs'),
        `const {test}=require('node:test')\ntest('a: failure',t=>{t.diagnostic('APPRAISE_SELENIUM_STEP '+JSON.stringify(${JSON.stringify(fail)}));throw new Error('Step one failed: mismatch')})`,
      )
      await writeFile(
        path.join(dir, 'second.test.cjs'),
        `const {test}=require('node:test')\ntest('b: skipped',{skip:true},()=>{})`,
      )
      const result = await promisify(execFile)(
        process.execPath,
        ['--test', '--test-reporter=./reporter.cjs', 'first.test.cjs', 'second.test.cjs'],
        { cwd: dir },
      ).then(
        ({ stdout }) => ({ code: 0, stdout }),
        error => ({ code: error.code, stdout: String(error.stdout) }),
      )
      expect(result.code).toBe(1)
      expect(
        parseSeleniumNativeResult({
          reportText: result.stdout,
          exitCode: result.code,
          expectedCases: [...expectedCases, { caseId: 'b', stepIds: ['three'] }],
        }).cases,
      ).toMatchObject([
        {
          caseId: 'a',
          status: 'failed',
          steps: [
            { stepId: 'one', status: 'failed' },
            { stepId: 'two', status: 'skipped' },
          ],
        },
        { caseId: 'b', status: 'skipped', steps: [{ stepId: 'three', status: 'skipped' }] },
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('retains ordered lifecycle acknowledgements without inventing a quit on failed launch', () => {
    const input = {
      reportText: JSON.stringify(
        report(
          [
            {
              caseId: 'a',
              outcome: 'failed',
              error: 'browser launch failed',
              steps: [],
              lifecycle: [{ caseId: 'a', event: 'launch-intent' }],
            },
          ],
          'failed',
        ),
      ),
      exitCode: 1,
      expectedCases,
    }
    expect(parseSeleniumBrowserLifecycle(input)).toEqual([{ caseId: 'a', events: ['launch-intent'] }])
    const bad = JSON.parse(input.reportText)
    bad.cases[0].lifecycle.push({ caseId: 'a', event: 'driver-quit-completed' })
    expect(() => parseSeleniumBrowserLifecycle({ ...input, reportText: JSON.stringify(bad) })).toThrow(/lifecycle/)
  })
})
