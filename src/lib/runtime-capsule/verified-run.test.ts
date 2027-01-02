import { parseCucumberReportText } from '@/lib/test-run/report-parser'
import { absentTerm } from '../../../packages/cucumber-runtime/src/public-examples'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { designMapping, designPlan } from '@/services/coordinator/journey-design-gates'
import { startJourneyObserver } from '@/services/coordinator/journey-observer-runtime'
import { observeJourney } from '@/services/coordinator/journey-observer'
import { generateExecutableBindings } from './binding-generator'
import { generateSupportFiles } from './file-generator'

it.concurrent.each([
  ['detail', false],
  ['empty', false],
  ['empty', true],
] as const)(
  'executes the verified %s search (grouped %s) in a fresh Cucumber process and reports drift as failed',
  async (kind, grouped) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-guard-'))
    const requests: string[] = []
    let drift = 'none'
    const server = createServer((req, res) => {
      requests.push(req.method + ' ' + req.url)
      if (drift === 'redirect') return res.writeHead(302, { Location: '/private' }).end()
      res.setHeader('Content-Type', 'text/html')
      if (grouped && req.url === '/explore?q=Peach') return res.end('<h2>No matching posts</h2>')
      if (req.url === '/explore?q=Apricot' && kind === 'empty') {
        const extra =
          drift === 'div'
            ? '<div>Unrelated item</div>'
            : drift === 'row'
              ? '<table><tr><td>Unrelated item</td></tr></table>'
              : ''
        return res.end('<h2>No matching posts</h2>' + extra)
      }
      if (req.url === '/post') return res.end('<h1>Apricot Jam</h1>')
      res.end(
        '<main><form method="' +
          (drift === 'form' ? 'POST' : 'GET') +
          '"><input type="search" name="q"><button>Search</button></form>' +
          (req.url?.includes('q=Apricot') ? '<a href="/post">Apricot Jam</a>' : '') +
          '</main>',
      )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    try {
      const probe = {
        id: kind,
        requirementIds: ['post'],
        route: '/explore',
        ...(kind === 'detail' ? { detailRoute: '/post' } : {}),
        kind,
        expected: kind === 'empty' ? 'No matching posts' : 'Apricot Jam',
        query: 'Apricot',
      }
      const browser = await startJourneyObserver()
      const [check] = await observeJourney(
        browser.page,
        {
          origin,
          allowSearch: true,
          routes: ['/explore', '/post'],
          environmentId: 'environment',
          journeyId: 'journey',
          targetProjectId: 'project',
          scopeHash: hashCanonical('scope'),
        },
        [probe],
        {
          before: () => {},
          after: () => {},
          observe: () => {},
          check: () => {},
        },
      ).finally(browser.close)
      expect(check.status, check.reason).toBe('VERIFIED')
      const plan = {
        discoveryObservationId: 'discovery',
        ...designPlan(origin, {
          probe,
          id: 'verified',
          observationId: check.afterId!,
          claimRevisionId: 'claim',
          evidenceHash: hashCanonical(check),
          bindings: check.bindings,
        }),
      }
      const mapping = designMapping(plan, {
        scenarioRevisionId: 'review',
        behavioralIntent: {
          ...plan.intent,
          steps: plan.intent.steps.map((step, i) => ({ ...step, stepId: 'step' + i })),
        },
      })
      const sealedDefinitions = mapping.steps.map(row => ({
        step: row.stepDefinition,
        definition: builtInStepDefinitions.find(d => d.identity.id === row.stepDefinition.id)!,
      }))
      const selectors = Object.fromEntries(
        mapping.steps.flatMap(row => row.locatorRequirements.map(r => [r.requirementId, r.reviewedSelector!.selector])),
      )
      const steps = mapping.steps.map((row, i) => ({
        id: 'op' + i,
        keywordText: 'When step ' + i,
        invocation: {
          step: row.stepDefinition,
          inputs: Object.fromEntries([
            ...row.parameters.map(p => [p.name, p.value]),
            ...row.locatorRequirements.map(r => [r.parameterName, r.requirementId]),
          ]),
        },
      }))
      const runtimeImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/index.js')).href
      const hooksImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/hooks.js')).href
      // Identical visible Gherkin phrases use separate frozen invocations and guard policies.
      const bindings = [{ caseId: 'test', steps }]
      if (grouped) {
        const other = structuredClone(steps)
        for (const { invocation } of other)
          for (const [key, value] of Object.entries(invocation.inputs))
            if (value === 'Apricot') invocation.inputs[key] = 'Peach'
        bindings.push({ caseId: 'other', steps: other })
      }
      const source = generateExecutableBindings({
        grouped,
        guarded: true,
        runtimeImport,
        sealedDefinitions,
        extensionModules: {},
        selectors,
        bindings,
      })
      const policy = {
        ...probe,
        origin,
        caseId: 'test',
        bindings: check.bindings,
        operations: plan.operations.flat(),
      }
      const support = generateSupportFiles(
        runtimeImport,
        hooksImport,
        true,
        grouped ? [policy, { ...policy, caseId: 'other', query: 'Peach' }] : policy,
      )
      await fs.writeFile(path.join(root, 'actions.mjs'), source)
      await fs.writeFile(path.join(root, 'hooks.mjs'), support[1].bytes)
      await fs.writeFile(
        path.join(root, 'test.feature'),
        'Feature: Guarded\n' +
          bindings
            .map(
              ({ caseId, steps }) =>
                '  @ts_suite_' +
                caseId +
                ' @tc_' +
                caseId +
                '\n  Scenario: Check\n' +
                steps.map(s => '    ' + s.keywordText).join('\n') +
                '\n',
            )
            .join('\n'),
      )
      for (drift of grouped
        ? ['none', 'div']
        : kind === 'empty'
          ? ['none', 'div', 'row']
          : ['none', 'form', 'redirect']) {
        requests.length = 0
        const result = await promisify(execFile)(
          process.execPath,
          [
            path.resolve('node_modules/@cucumber/cucumber/bin/cucumber.js'),
            'test.feature',
            '--import',
            'actions.mjs',
            '--import',
            'hooks.mjs',
          ],
          {
            cwd: root,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: origin,
              BROWSER: 'chromium',
              HEADLESS: 'true',
              APPRAISE_ENV_PASSWORD: '',
              APPRAISE_ENV_USERNAME: '',
            },
            timeout: 30000,
          },
        )
          .then(data => ({ ok: true, ...data }))
          .catch(error => ({ ok: false, stdout: String(error.stdout), stderr: String(error.stderr) }))
        expect(result.stdout + result.stderr).not.toContain('Apricot')
        expect(result.ok, result.stdout.slice(-2000) + result.stderr.slice(-1000)).toBe(drift === 'none')
        const outcome = result.stdout.match(/\{"event":"scenario::end".*?\}\}/g)
        expect(outcome).toHaveLength(bindings.length)
        if (grouped) {
          expect(result.stdout + result.stderr).not.toContain('Peach')
          expect(JSON.parse(outcome![1]).data).toMatchObject({ status: 'passed', scenarioName: 'other' })
        }
        expect(JSON.parse(outcome![0]).data.status).toBe(drift === 'none' ? 'passed' : 'failed')
        expect(requests).toEqual(
          kind === 'empty'
            ? ['GET /explore', 'GET /explore?q=Apricot', ...(grouped ? ['GET /explore', 'GET /explore?q=Peach'] : [])]
            : drift === 'none'
              ? ['GET /explore', 'GET /explore?q=Apricot', 'GET /post']
              : ['GET /explore'],
        )
      }
    } finally {
      server.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  },
  110000,
)

it.concurrent.each([
  'MATCH',
  'NO_MATCH',
  'PREFIX',
  'CASE_VARIANT',
  'LIVE_TYPO',
  'WORD',
  'WORD_PAIR',
  'WORD_SPACE',
  'DEHYPHENATED',
] as const)(
  'reuses one prepared %s search when the visible article changes and fails closed on absent or wrong results',
  async variant => {
    const live = variant === 'LIVE_TYPO'
    const negative = variant === 'NO_MATCH'
    const custom = {
      WORD: ['Apricot-Jam', 'Plum-Tart'],
      WORD_PAIR: ['Apricot-Jam today', 'Plum-Tart tomorrow'],
      WORD_SPACE: ['Apricot-Jam ', 'Plum-Tart '],
      DEHYPHENATED: ['Apricot Jam today only', 'Plum Tart tomorrow only'],
    }
    const extended = variant in custom
    const firstTitle = extended ? 'Apricot-Jam today only' : 'Apricot Jam'
    const nextTitle = extended ? 'Plum-Tart tomorrow only' : 'Plum Tart'
    const queryFor = (name: string) =>
      extended
        ? custom[variant as keyof typeof custom][name === firstTitle ? 0 : 1]
        : negative
          ? absentTerm([
              { role: 'heading', title: name },
              { role: 'heading', title: 'Other post' },
            ])!
          : variant === 'CASE_VARIANT'
            ? name === 'Apricot Jam'
              ? 'aPRICOT jAM'
              : 'pLUM tART'
            : variant === 'PREFIX'
              ? name.slice(0, Math.ceil(name.length / 2)).trim()
              : name
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-dynamic-'))
    const requests: string[] = []
    let title: string | undefined = firstTitle
    let wrongResult = false
    const server = createServer((request, response) => {
      requests.push(request.method + ' ' + request.url)
      response.setHeader('Content-Type', 'text/html')
      const query = new URL(request.url!, 'http://local.invalid').searchParams.get('q')
      if (live) {
        response.end(
          '<header><form method="GET"><input type="search" name="q" aria-label="Search posts"><button>Search</button></form><section></section></header><main>' +
            (title ? '<article><h2>' + title + '</h2></article>' : '') +
            '</main>' +
            '<script>const field=document.querySelector("input");let typo=false;field.oninput=()=>{const title=document.querySelector("article h2")?.textContent; if(field.value===title+"x") typo=true;document.querySelector("section").innerHTML=typo&&field.value===title&&' +
            String(!wrongResult) +
            '?"<ul><li>"+title+"</li></ul>":"<ul><li>Wrong result</li></ul>"}</script>',
        )
        return
      }
      if (query) {
        const result =
          negative && title && query === queryFor(title)
            ? '<h2>No matching posts</h2>' + (wrongResult ? '<div>Unrelated item</div>' : '')
            : title && query === queryFor(title) && !wrongResult
              ? `<article><h2>${title}</h2></article>`
              : '<article><h2>Wrong result</h2></article>'
        response.end(
          negative
            ? result
            : `<main><form method="GET"><input type="search" name="q" aria-label="Search posts"><button>Search</button></form>${result}</main>`,
        )
        return
      }
      response.end(
        `<main><form method="GET"><input type="search" name="q" aria-label="Search posts"><button>Search</button></form>` +
          '<script>document.body.setAttribute("aria-busy","true");setTimeout(()=>document.body.removeAttribute("aria-busy"),700)</script>' +
          (title ? `<article><h2>${title}</h2></article><article><h2>Other post</h2></article>` : '<h2>No posts</h2>') +
          '</main>',
      )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    try {
      const probe = {
        id: 'current-public-post',
        requirementIds: ['find-post'],
        route: '/explore',
        kind: negative ? ('empty' as const) : ('search' as const),
        region: live ? ('header' as const) : ('main' as const),
        ...(live && { live: true as const, initialQuery: 'Apricot Jamx' }),
        fieldName: 'Search posts',
        query: queryFor(firstTitle),
        expected: negative ? 'No matching posts' : firstTitle,
        dataRule: {
          source: 'public' as const,
          articlesOnly: true as const,
          first: true as const,
          variant: live ? ('MATCH' as const) : variant,
          ...(live && { setup: 'TYPO' as const }),
        },
      }
      const observer = await startJourneyObserver()
      const [check] = await observeJourney(
        observer.page,
        {
          origin,
          allowSearch: true,
          routes: ['/explore'],
          environmentId: 'environment',
          journeyId: 'journey',
          targetProjectId: 'project',
          scopeHash: hashCanonical('dynamic-scope'),
        },
        [probe],
        { before: () => {}, after: () => {}, observe: () => {}, check: () => {} },
      ).finally(observer.close)
      expect(check.status, check.reason).toBe('VERIFIED')
      const plan = {
        discoveryObservationId: 'discovery',
        ...designPlan(origin, {
          probe,
          id: 'verified',
          observationId: check.afterId!,
          claimRevisionId: 'claim',
          evidenceHash: hashCanonical(check),
          bindings: check.bindings,
        }),
      }
      const mapping = designMapping(plan, {
        scenarioRevisionId: 'review',
        behavioralIntent: {
          ...plan.intent,
          steps: plan.intent.steps.map((step, index) => ({ ...step, stepId: 'step' + index })),
        },
      })
      const sealedDefinitions = mapping.steps.map(row => ({
        step: row.stepDefinition,
        definition: builtInStepDefinitions.find(definition => definition.identity.id === row.stepDefinition.id)!,
      }))
      const selectors = Object.fromEntries(
        mapping.steps.flatMap(row =>
          row.locatorRequirements.map(requirement => [
            requirement.requirementId,
            requirement.reviewedSelector!.selector,
          ]),
        ),
      )
      const steps = mapping.steps.map((row, index) => ({
        keywordText: 'When step ' + index,
        invocation: {
          step: row.stepDefinition,
          inputs: Object.fromEntries([
            ...row.parameters.map(parameter => [parameter.name, parameter.value]),
            ...row.locatorRequirements.map(requirement => [requirement.parameterName, requirement.requirementId]),
          ]),
        },
      }))
      const runtimeImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/index.js')).href
      const hooksImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/hooks.js')).href
      const bindings = [{ caseId: 'dynamic', steps }]
      const policy = {
        ...probe,
        origin,
        caseId: 'dynamic',
        bindings: check.bindings,
        operations: plan.operations.flat(),
      }
      const actionSource = generateExecutableBindings({
        grouped: true,
        guarded: true,
        runtimeImport,
        sealedDefinitions,
        extensionModules: {},
        selectors,
        bindings,
      })
      const support = generateSupportFiles(runtimeImport, hooksImport, true, policy)
      await fs.writeFile(path.join(root, 'actions.mjs'), actionSource)
      await fs.writeFile(path.join(root, 'hooks.mjs'), support[1].bytes)
      await fs.writeFile(
        path.join(root, 'test.feature'),
        'Feature: Dynamic public search\n  @ts_suite @tc_dynamic\n  Scenario: Find the current post\n' +
          steps.map(step => '    ' + step.keywordText).join('\n') +
          '\n',
      )
      for (const situation of ['initial', 'changed', 'missing', 'wrong-result'] as const) {
        title = situation === 'missing' ? undefined : situation === 'initial' ? firstTitle : nextTitle
        wrongResult = situation === 'wrong-result'
        requests.length = 0
        const result = await promisify(execFile)(
          process.execPath,
          [
            path.resolve('node_modules/@cucumber/cucumber/bin/cucumber.js'),
            'test.feature',
            '--import',
            'actions.mjs',
            '--import',
            'hooks.mjs',
            '--format',
            'json:report.json',
          ],
          {
            cwd: root,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: origin,
              BROWSER: 'chromium',
              HEADLESS: 'true',
              APPRAISE_ENV_PASSWORD: '',
              APPRAISE_ENV_USERNAME: '',
            },
            timeout: 30000,
          },
        )
          .then(data => ({ ok: true, ...data }))
          .catch(error => ({ ok: false, stdout: String(error.stdout), stderr: String(error.stderr) }))
        expect(result.stdout + result.stderr).not.toContain(firstTitle)
        expect(result.stdout + result.stderr).not.toContain(nextTitle)
        expect(result.ok, result.stdout.slice(-1000) + result.stderr.slice(-500)).toBe(
          situation === 'initial' || situation === 'changed',
        )
        const outcome = result.stdout.match(/\{"event":"scenario::end".*?\}\}/g)
        expect(outcome, situation).toHaveLength(1)
        expect(JSON.parse(outcome![0]).data.status).toBe(result.ok ? 'passed' : 'failed')
        const report = await fs.readFile(path.join(root, 'report.json'), 'utf8')
        const stored = parseCucumberReportText(report).features[0].scenarios[0].steps
        expect(stored.some(step => 'publicComparison' in step)).toBe(false)
        const comparisons = parseCucumberReportText(report, 'sealed report', true)
          .features[0].scenarios[0].steps.map(step => step.publicComparison)
          .filter(Boolean)
        if (live && result.ok)
          expect(comparisons).toContainEqual(
            expect.objectContaining({ check: 'suggestion', query: title, actual: title, expected: title }),
          )
        else expect(comparisons).not.toContainEqual(expect.objectContaining({ check: 'suggestion' }))
        expect(requests[0]).toBe('GET /explore')
        if (live || situation === 'missing') expect(requests).toEqual(['GET /explore'])
        else expect(requests).toContain('GET /explore?' + new URLSearchParams({ q: queryFor(title!) }))
      }
    } finally {
      server.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  },
  150000,
)
