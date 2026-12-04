import { strictLocatorExpectation } from '@/lib/native-compiler/strict-locator'
import { viewportWidthExpectation, pageCapabilities } from '@/lib/native-compiler/page-capabilities'
import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { z } from 'zod'
import { runtimeCapsuleHashSchema } from './contracts'
import type { compileFrozenJourney } from './journey-native-plan'
import type { JourneyCapsuleSource } from './journey-source'

const absolutePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(p => path.isAbsolute(p) && path.normalize(p) === p && !/[\0\r\n]/.test(p))
const file = z.object({ path: absolutePath, hash: runtimeCapsuleHashSchema }).strict()
export const nativeReceiptSchema = z
  .object({
    version: z.literal(1),
    nativePreflight: z.literal('typed-v1').optional(),
    compiler: z
      .object({
        id: z.literal('appraise.native'),
        version: z.enum(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']),
      })
      .strict(),
    target: z.enum(['playwright', 'selenium']),
    script: z.enum(['appraise.playwright.cjs', 'appraise.selenium.cjs']),
    sourceHash: runtimeCapsuleHashSchema,
    planHash: runtimeCapsuleHashSchema,
    projectPackage: file,
    frameworkPackage: file,
    frameworkEntry: file,
    browser: file,
    driver: file.optional(),
    qaNoSandbox: z.boolean(),
    scenarioRevisionId: z.string().min(1),
    scenarioContentHash: runtimeCapsuleHashSchema,
    caseTitle: z.string(),
    steps: z
      .array(
        z
          .object({
            id: z.string(),
            approvedStepId: z.string().min(1),
            expected: z.string().optional(),
            gherkinStep: z.string(),
          })
          .strict(),
      )
      .min(1)
      .max(128),
  })
  .strict()
  .refine(r => r.script === `appraise.${r.target}.cjs` && Boolean(r.driver) === (r.target === 'selenium'))
export type NativeExecutionReceipt = z.infer<typeof nativeReceiptSchema>

async function identifyFile(p: string) {
  const resolved = await fs.realpath(p)
  if (!(await fs.stat(resolved)).isFile()) throw new Error('Native runtime requires an installed regular file.')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(resolved)) hash.update(chunk)
  return { path: resolved, hash: 'sha256:' + hash.digest('hex') }
}

type NativeExecutionSource = {
  identity: Pick<JourneyCapsuleSource['identity'], 'scenarioRevisionId' | 'scenarioContentHash' | 'nativePreflight'>
  selection: ReadonlyArray<{
    testCase: {
      title: string
      steps: ReadonlyArray<{ id: string; gherkinStep: string; invocation: { inputs: Record<string, unknown> } }>
    }
  }>
}

export async function sealNativeExecution(
  compiled: ReturnType<typeof compileFrozenJourney>,
  source: NativeExecutionSource,
) {
  const packagePath = process.env.APPRAISE_NATIVE_RUNTIME_PACKAGE || path.join(process.cwd(), 'package.json')
  const runtime = createRequire(packagePath)
  const pkg = compiled.target === 'playwright' ? 'playwright' : 'selenium-webdriver'
  const chrome = process.env.CHROME_BIN
  const driver = process.env.CHROMEDRIVER_PATH
  if (!chrome || (compiled.target === 'selenium' && !driver))
    throw new Error('Native pilot requires an explicit local Chrome binary and Selenium requires its local driver.')
  const [projectPackage, frameworkEntry, frameworkPackage, browser, driverIdentity] = await Promise.all([
    identifyFile(packagePath),
    identifyFile(runtime.resolve(pkg)),
    identifyFile(runtime.resolve(pkg + '/package.json')),
    identifyFile(chrome),
    compiled.target === 'selenium' ? identifyFile(driver!) : undefined,
  ])
  const selected = source.selection[0]!.testCase
  return nativeReceiptSchema.parse({
    version: 1,
    ...(source.identity.nativePreflight ? { nativePreflight: source.identity.nativePreflight } : {}),
    compiler: compiled.compiler,
    target: compiled.target,
    script: compiled.filename,
    sourceHash: compiled.sourceHash,
    planHash: compiled.planHash,
    projectPackage,
    frameworkPackage,
    frameworkEntry,
    browser,
    ...(driverIdentity ? { driver: driverIdentity } : {}),
    qaNoSandbox: process.env.APPRAISE_QA_NO_SANDBOX === '1',
    scenarioRevisionId: source.identity.scenarioRevisionId,
    scenarioContentHash: source.identity.scenarioContentHash,
    caseTitle: selected.title,
    steps: selected.steps.map((step, i) => {
      const operation = compiled.operationIds[i]
      const expected =
        operation === pageCapabilities[0].id
          ? viewportWidthExpectation
          : (strictLocatorExpectation(operation, step.invocation.inputs) ?? step.invocation.inputs.expected)
      return {
        id: step.id,
        approvedStepId: compiled.approvedStepIds[i],
        ...(typeof expected === 'string' ? { expected } : {}),
        gherkinStep: step.gherkinStep,
      }
    }),
  })
}

export async function verifyNativeInstallation(r: NativeExecutionReceipt) {
  const runtime = createRequire(r.projectPackage.path)
  const pkg = r.target === 'playwright' ? 'playwright' : 'selenium-webdriver'
  if (
    (await fs.realpath(runtime.resolve(pkg))) !== r.frameworkEntry.path ||
    (await fs.realpath(runtime.resolve(pkg + '/package.json'))) !== r.frameworkPackage.path
  )
    throw new Error('Native framework resolution changed after sealing.')
  await Promise.all(
    [r.projectPackage, r.frameworkPackage, r.frameworkEntry, r.browser, ...(r.driver ? [r.driver] : [])].map(
      async identity => {
        const actual = await identifyFile(identity.path)
        if (actual.path !== identity.path || actual.hash !== identity.hash)
          throw new Error('Native runtime identity changed after sealing.')
      },
    ),
  )
}
