import { advancedArtifactOperations, advancedArtifactDependencyVersions } from './advanced-artifact-contracts'
import { advancedArtifactRuntime, advancedPdfWorker } from './advanced-artifact-runtime'
import { playwrightAdvancedArtifactFunctions, playwrightAdvancedArtifactSource } from './playwright-advanced-artifacts'
import { seleniumAdvancedArtifactSource } from './selenium-advanced-artifacts'
import lock from './advanced-artifact-package-lock.json' with { type: 'json' }
type Input = {
  name: string
  type: 'string' | 'number' | 'locator'
  required: true
  description: string
  constraints?: { minimum?: number; maximum?: number; pattern?: string }
}
const field = (name: string, type: Input['type'], description: string, constraints?: Input['constraints']): Input => ({
  name,
  type,
  required: true,
  description,
  ...(constraints ? { constraints } : {}),
})
const ref = (name: string) =>
  field(name, 'string', 'Exact case-local typed reference.', { pattern: '^[A-Za-z_][A-Za-z0-9_.-]{0,100}$' })
const numeric = (name: string, minimum: number, maximum: number, description: string) =>
  field(name, 'number', description, { minimum, maximum })
const file = ref('variableName')
const props = {
  'artifact.file.assert.json.equals': {
    title: 'Assert downloaded JSON value',
    summary: 'Assert exact JSON equality at an RFC 6901 pointer in an owned staged file (1 MiB max).',
    inputs: [
      file,
      field('pointer', 'string', 'JSON pointer; empty means root.'),
      field('expectedJson', 'string', 'Expected JSON literal.'),
    ],
    exampleInputs: { variableName: 'download', pointer: '/total', expectedJson: '42' },
  },
  'artifact.file.assert.csv.cell': {
    title: 'Assert downloaded CSV cell',
    summary: 'Assert a named column cell in a specific zero-based data row of a UTF-8 CSV.',
    inputs: [
      file,
      numeric('row', 0, 9999, 'Zero-based data row, excludes header.'),
      field('column', 'string', 'Exact unique CSV header.'),
      field('expected', 'string', 'Expected cell text.'),
    ],
    exampleInputs: { variableName: 'download', row: 0, column: 'total', expected: '42' },
  },
  'artifact.file.assert.pdf.contains': {
    title: 'Assert downloaded PDF text',
    summary: 'Assert bounded extracted PDF text; no OCR, encrypted or large documents admitted.',
    inputs: [file, field('expected', 'string', 'Required PDF text fragment.')],
    exampleInputs: { variableName: 'download', expected: 'Invoice' },
  },
  'browser.visual.capture.stable': {
    title: 'Capture stable visual element',
    summary:
      'Require known viewport, 1x pixel ratio, loaded fonts and two pixel-identical captures; use fixed native viewport beforehand.',
    inputs: [
      field('elementName', 'locator', 'Unique browser element.'),
      ref('variableName'),
      numeric('viewportWidth', 1, 3000, 'Expected viewport CSS pixels wide.'),
      numeric('viewportHeight', 1, 3000, 'Expected viewport CSS pixels high.'),
      numeric('settleMs', 100, 2000, 'Interval between identical captures.'),
    ],
    exampleInputs: {
      elementName: '#picture',
      variableName: 'screenshot',
      viewportWidth: 800,
      viewportHeight: 600,
      settleMs: 200,
    },
  },
  'browser.visual.compare.baseline': {
    title: 'Compare screenshot with reviewed PNG',
    summary:
      'Exact image dimensions, compare pixels with channel tolerance, retain binary diff screenshot and typed metrics; immediately assert comparison.',
    inputs: [
      file,
      field('baselineRef', 'string', 'Explicit immutable reviewed PNG fixture reference.', {
        pattern: '^fixture:[A-Za-z0-9][A-Za-z0-9._-]{0,127}:sha256:[a-f0-9]{64}$',
      }),
      ref('comparisonVariable'),
      ref('diffVariable'),
      numeric('channelTolerance', 0, 255, 'Maximum per channel absolute difference.'),
    ],
    exampleInputs: {
      variableName: 'screenshot',
      baselineRef: 'fixture:baseline.png:sha256:' + 'a'.repeat(64),
      comparisonVariable: 'visual',
      diffVariable: 'visualDiff',
      channelTolerance: 0,
    },
  },
  'browser.visual.assert.comparison': {
    title: 'Assert visual difference ratio',
    summary: 'Assert changed pixel ratio from a reviewed prior comparison; zero requires pixel exact match.',
    inputs: [ref('comparisonVariable'), numeric('maxDiffRatio', 0, 1, 'Maximum fraction of changed pixels.')],
    exampleInputs: { comparisonVariable: 'visual', maxDiffRatio: 0 },
  },
  'browser.accessibility.scan': {
    title: 'Scan scoped accessibility rules',
    summary:
      'Run pinned axe-core WCAG A/AA-tagged checks against a unique CSS scope; retain only rule IDs and counts. Does not prove accessibility conformance.',
    inputs: [field('elementName', 'locator', 'Unique same-document CSS scope.'), ref('scanVariable')],
    exampleInputs: { elementName: '#audit', scanVariable: 'audit' },
  },
  'browser.accessibility.assert.scan': {
    title: 'Assert accessibility result limits',
    summary: 'Assert maximum total violation and incomplete affected-node counts from reviewed prior scan.',
    inputs: [
      ref('scanVariable'),
      numeric('maxViolations', 0, 1000, 'Allowed violation nodes.'),
      numeric('maxIncomplete', 0, 1000, 'Allowed incomplete nodes.'),
    ],
    exampleInputs: { scanVariable: 'audit', maxViolations: 0, maxIncomplete: 0 },
  },
} as const
export const advancedArtifactDescriptors = Object.keys(advancedArtifactOperations).map(key => {
  const id = key as keyof typeof advancedArtifactOperations
  return {
    id,
    version: '1' as const,
    runtime: 'browser' as const,
    mutates: false,
    engines: ['playwright', 'selenium'] as const,
    ...props[id],
    outputs:
      id === 'browser.visual.capture.stable'
        ? [{ name: 'variableName', type: 'screenshot', description: 'Owned stable native screenshot.' }]
        : id === 'browser.visual.compare.baseline'
          ? [
              { name: 'comparisonVariable', type: 'visualComparison', description: 'Opaque count/digest metric.' },
              { name: 'diffVariable', type: 'screenshot', description: 'Owned binary diff.' },
            ]
          : id === 'browser.accessibility.scan'
            ? [{ name: 'scanVariable', type: 'accessibilityScan', description: 'Opaque rule count metric.' }]
            : [],
  }
})
export function advancedArtifactImplementationMaterial(
  id: keyof typeof advancedArtifactOperations,
  engine: 'playwright' | 'selenium',
) {
  return {
    id,
    engine,
    version: '1',
    action: engine === 'playwright' ? playwrightAdvancedArtifactFunctions[id] : advancedArtifactOperations[id].name,
    source: engine === 'playwright' ? playwrightAdvancedArtifactSource : seleniumAdvancedArtifactSource,
    runtime: advancedArtifactRuntime,
    worker: advancedPdfWorker,
    dependencyVersions: advancedArtifactDependencyVersions,
    lock,
  }
}
