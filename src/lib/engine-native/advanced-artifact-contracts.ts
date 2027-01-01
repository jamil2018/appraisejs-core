import { z } from 'zod'

export const advancedArtifactDependencyVersions = {
  'axe-core': '4.14.1',
  pngjs: '7.0.0',
  'csv-parse': '7.0.3',
  'pdfjs-dist': '6.5.438',
} as const
const variable = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,100}$/)
const text = z.string().max(4096)
const pointer = z
  .string()
  .max(1024)
  .refine(s => s === '' || (s.startsWith('/') && !/~(?![01])/u.test(s)))
const baseline = z.string().regex(/^fixture:[A-Za-z0-9][A-Za-z0-9._-]{0,127}:sha256:[a-f0-9]{64}$/)
const count = (max: number) => z.number().int().min(0).max(max)
const json = text.refine(s => {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}, 'Expected valid JSON')
export const advancedArtifactOperations = {
  'artifact.file.assert.json.equals': {
    name: 'assertStagedJson',
    inputs: z.object({ variableName: variable, pointer, expectedJson: json }).strict(),
  },
  'artifact.file.assert.csv.cell': {
    name: 'assertStagedCsvCell',
    inputs: z.object({ variableName: variable, row: count(9999), column: text.min(1), expected: text }).strict(),
  },
  'artifact.file.assert.pdf.contains': {
    name: 'assertStagedPdfContains',
    inputs: z.object({ variableName: variable, expected: text.min(1) }).strict(),
  },
  'browser.visual.capture.stable': {
    name: 'captureStableVisual',
    inputs: z
      .object({
        elementName: z.string().min(1).max(512),
        variableName: variable,
        viewportWidth: z.number().int().min(1).max(3000),
        viewportHeight: z.number().int().min(1).max(3000),
        settleMs: z.number().int().min(100).max(2000),
      })
      .strict(),
  },
  'browser.visual.compare.baseline': {
    name: 'compareVisualBaseline',
    inputs: z
      .object({
        variableName: variable,
        baselineRef: baseline,
        comparisonVariable: variable,
        diffVariable: variable,
        channelTolerance: count(255),
      })
      .strict()
      .refine(p => new Set([p.variableName, p.comparisonVariable, p.diffVariable]).size === 3),
  },
  'browser.visual.assert.comparison': {
    name: 'assertVisualComparison',
    inputs: z.object({ comparisonVariable: variable, maxDiffRatio: z.number().finite().min(0).max(1) }).strict(),
  },
  'browser.accessibility.scan': {
    name: 'scanAccessibility',
    inputs: z.object({ elementName: z.string().min(1).max(512), scanVariable: variable }).strict(),
  },
  'browser.accessibility.assert.scan': {
    name: 'assertAccessibilityScan',
    inputs: z.object({ scanVariable: variable, maxViolations: count(1000), maxIncomplete: count(1000) }).strict(),
  },
} as const

export type AdvancedArtifactOperation = keyof typeof advancedArtifactOperations
export function validateAdvancedArtifactInputs(id: AdvancedArtifactOperation, raw: unknown) {
  return advancedArtifactOperations[id].inputs.parse(raw)
}

type Step = { operationId: string; inputs: Record<string, unknown> }
export function assertAdvancedArtifactPairs(steps: readonly Step[]) {
  for (const [i, step] of steps.entries()) {
    const following = steps[i + 1]
    if (
      step.operationId === 'browser.visual.compare.baseline' &&
      (following?.operationId !== 'browser.visual.assert.comparison' ||
        following.inputs.comparisonVariable !== step.inputs.comparisonVariable)
    )
      throw Error('A visual comparison must be followed by its explicit assertion.')
    if (
      step.operationId === 'browser.accessibility.scan' &&
      (following?.operationId !== 'browser.accessibility.assert.scan' ||
        following.inputs.scanVariable !== step.inputs.scanVariable)
    )
      throw Error('An accessibility scan must be followed by its explicit assertion.')
  }
}
