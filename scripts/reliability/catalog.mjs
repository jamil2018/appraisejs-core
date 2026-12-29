import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database.ts'
import { hashQualityJourneyExecutionValue } from '../../src/lib/quality-journey/index.ts'
import { ensureBuiltInStepDefinitionReadiness } from '../../src/services/step-definition/built-in-readiness-service.ts'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../packages/cucumber-runtime/src/step-definitions/index.ts'

import { generateUniqueTestCaseIdentifier } from '../../src/lib/test-case-utils.ts'
import { generateUniqueTestSuiteIdentifier } from '../../src/lib/test-suite-utils.ts'

function identifier(targetProjectId, name) {
  return { create: { name, type: 'IDENTIFIER', tagExpression: '@' + name, targetProjectId } }
}

export const sizes = [
  ['small', 2, 2],
  ['medium', 10, 5],
  ['large', 32, 10],
]

// Two read-only built-ins and the natural-language Browsing selection in e2e/first-test.spec.ts.
function step(id, inputs, order) {
  const definition = builtInStepDefinitions.find(d => d.identity.id === id)
  const step = { id, version: '1', definitionHash: computeStepReferenceHash(definition) }
  const label = definition.intent.title + ' ' + Object.values(inputs).at(-1)
  return {
    order,
    label,
    gherkinStep: (order === 1 ? 'Given ' : 'Then ') + label,
    icon: order === 1 ? 'NAVIGATION' : 'MOUSE',
    invocationJson: JSON.stringify({ step, inputs }),
  }
}

export async function seed(db, dir, baseUrl, record) {
  const receipt = await ensureBuiltInStepDefinitionReadiness(db)
  assert.equal(receipt.conflicting, 0)
  const projects = []
  for (const [size, modules, perModule] of sizes) {
    const canonicalPath = join(dir, size)
    mkdirSync(canonicalPath)
    const targetProjectId = '00000000-0000-4000-8000-' + String(modules).padStart(12, '0')
    await createTargetProjectFixture(db, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'soak:' + size,
      canonicalPath,
      displayName: 'Catalog ' + size,
      fingerprint: hashQualityJourneyExecutionValue(size),
    })
    await db.environment.create({ data: { targetProjectId, baseUrl, name: 'Staging' } })
    const ids = []
    for (let m = 1; m <= modules; m++) {
      const { id: moduleId } = await db.module.create({ data: { name: size + ' section ' + m, targetProjectId } })
      const group = await db.locatorGroup.create({
        data: { targetProjectId, moduleId, name: 'Products ' + m, route: '/catalog' },
      })
      const { id: target } = await db.locator.create({
        data: { targetProjectId, locatorGroupId: group.id, name: 'Product title ' + m, value: 'h1' },
      })
      for (let s = 1; s <= perModule; s++) {
        await seedSuite(db, { targetProjectId, moduleId, target, size, m, s }, ids)
      }
    }
    const where = { targetProjectId }
    const counts = [
      await db.module.count({ where }),
      await db.testSuite.count({ where }),
      await db.testCase.count({ where }),
      await db.testCaseStep.count({ where: { testCase: where } }),
    ]
    assert.deepEqual(counts, [modules, modules * perModule, modules * perModule * 4, modules * perModule * 8])
    const project = { size, targetProjectId, ids: ids.sort() }
    record({ project, counts })
    projects.push(project)
  }
  return projects
}

async function seedSuite(db, { targetProjectId, moduleId, target, size, m, s }, ids) {
  const selected = m === 1 && s === 1
  const suite = await db.testSuite.create({
    data: {
      name: selected ? 'Browsing' : size + ' category ' + m + '-' + s,
      targetProjectId,
      moduleId,
      tags: identifier(targetProjectId, generateUniqueTestSuiteIdentifier()),
      testCases: {
        create: [1, 2, 3, 4].map(item => {
          const text = size + ' product ' + m + '-' + s + '-' + item
          return {
            tags: identifier(targetProjectId, generateUniqueTestCaseIdentifier()),
            title: text,
            targetProjectId,
            description: 'Check that the catalog shows ' + text,
            steps: {
              create: [
                step('browser.navigation.goto', { url: '/catalog/' + size + '/' + m + '-' + s + '-' + item }, 1),
                step('browser.assertions.text', { target, text }, 2),
              ],
            },
          }
        }),
      },
    },
    include: { testCases: { select: { id: true } } },
  })
  if (selected) ids.push(...suite.testCases.map(c => c.id))
}
