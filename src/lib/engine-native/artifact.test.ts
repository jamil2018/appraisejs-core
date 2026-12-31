import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import {
  sealNativeArtifact,
  readNativeArtifact,
  nativeArtifactFiles,
  nativeArtifactJson,
  type EngineNativePlan,
  type NativeEngine,
} from './artifact'

const action = { id: 'open', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) }
const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'case-50',
      scenarioRevisionId: 'revision-1',
      title: 'Shipping from $50',
      steps: [
        { stepId: 'open', operationId: 'browser.navigation.goto', version: '1', inputs: { url: '/checkout' }, action },
        {
          stepId: 'check',
          operationId: 'browser.text.assertion.assert.element.equals.text',
          version: '1',
          inputs: { elementName: '#shipping', elementText: 'Free', shouldEqual: true },
          action: { ...action, id: 'check', definitionHash: 'sha256:' + 'b'.repeat(64) },
        },
      ],
    },
  ],
}
const projectId = 'project-50'
const generate = (engine: NativeEngine, value = plan) =>
  engine === 'playwright' ? preparePlaywrightArtifact(value) : prepareSeleniumArtifact(value)

describe('engine-native immutable source', () => {
  it.each(['playwright', 'selenium'] as const)(
    'seals actual %s files and shares exact bytes across both consumers',
    engine => {
      const sealed = sealNativeArtifact({ projectId, engine, plan, generated: generate(engine) })
      const input = { projectId, engine, artifactHash: sealed.artifactHash, artifactJson: nativeArtifactJson(sealed) }
      const managed = nativeArtifactFiles(input)
      const exported = nativeArtifactFiles(input)
      expect(managed).toEqual(exported)
      expect(managed.map(f => [f.path, f.bytes.toString('utf8')])).toEqual(
        generate(engine).files.map(f => [f.path, f.source]),
      )
      expect(readNativeArtifact(input)).toEqual(sealed)
      expect(sealNativeArtifact({ projectId, engine, plan, generated: generate(engine) })).toEqual(sealed)
    },
  )

  it('retains separate engine identities and rejects the other engine at preparation or read', () => {
    const pw = sealNativeArtifact({ projectId, engine: 'playwright', plan, generated: generate('playwright') })
    const sel = sealNativeArtifact({ projectId, engine: 'selenium', plan, generated: generate('selenium') })
    expect(pw.artifactHash).not.toBe(sel.artifactHash)
    expect(pw.artifact.executableHash).not.toBe(sel.artifact.executableHash)
    expect(() =>
      sealNativeArtifact({ projectId, engine: 'selenium', plan, generated: generate('playwright') }),
    ).toThrow(/engine/)
    expect(() =>
      readNativeArtifact({
        projectId,
        engine: 'selenium',
        artifactJson: nativeArtifactJson(pw),
        artifactHash: pw.artifactHash,
      }),
    ).toThrow(/identity/)
  })

  it('a different scenario revision retains distinct approval identity even when code is identical', () => {
    const old = sealNativeArtifact({ projectId, engine: 'selenium', plan, generated: generate('selenium') })
    const revised = { cases: plan.cases.map(c => ({ ...c, scenarioRevisionId: 'revision-2' })) }
    const current = sealNativeArtifact({
      projectId,
      engine: 'selenium',
      plan: revised,
      generated: generate('selenium', revised),
    })
    expect(old.artifactHash).not.toEqual(current.artifactHash)
    expect(old.artifact.planHash).not.toEqual(current.artifact.planHash)
  })

  it('refuses changed source, missing mapping, wrong project and non-native runner', () => {
    const generated = generate('playwright')
    const sealed = sealNativeArtifact({ projectId, engine: 'playwright', plan, generated })
    const input = {
      projectId,
      engine: 'playwright' as const,
      artifactJson: nativeArtifactJson(sealed),
      artifactHash: sealed.artifactHash,
    }
    const modified = {
      ...sealed.artifact,
      files: sealed.artifact.files.map((f, i) => (i ? f : { ...f, source: f.source + '\n' })),
    }
    expect(() => readNativeArtifact({ ...input, artifactJson: JSON.stringify(modified) })).toThrow(/changed/)
    expect(() => readNativeArtifact({ ...input, projectId: 'other' })).toThrow(/identity/)
    expect(() =>
      sealNativeArtifact({
        projectId,
        engine: 'playwright',
        plan,
        generated: { ...generated, stepMappings: generated.stepMappings.slice(1) },
      }),
    ).toThrow(/mappings/)
    expect(() =>
      sealNativeArtifact({
        projectId,
        engine: 'playwright',
        plan,
        generated: { ...generated, entrypoint: ['cucumber-js', 'test'] },
      }),
    ).toThrow(/entry point/)
  })
})
