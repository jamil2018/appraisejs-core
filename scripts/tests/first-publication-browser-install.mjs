import { generateKeyPairSync, sign } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { canonicalReleaseManifest, inspectReleaseSignature } from '../first-scenario-review/official-release.mjs'
import { measureFixtureInstallation, sha256 } from './fixtures/first-publication-installed-binding.mjs'

const root = process.cwd()
const fixture = process.env.APPRAISE_PUBLICATION_SERVICE_FIXTURE
if (!fixture || dirname(root) !== fixture || !fixture.includes('/first-publication-service-packaged-')) {
  throw new Error('Expected the independently unpacked fixture directory')
}

if (process.argv[2] === 'overlay') {
  const custody = 'src/services/authoring/first-publication-v2-custody.ts'
  const controls = 'src/services/authoring/first-publication-browser-control.tsx'
  const page = 'src/app/(base)/authoring/drafts/[draftId]/page.tsx'
  copyFileSync(custody, join(fixture, 'stock-custody.ts'))
  copyFileSync('scripts/tests/fixtures/first-publication-browser-custody.fixture.ts', custody)
  copyFileSync('scripts/tests/fixtures/first-publication-browser-control.fixture.tsx', controls)
  const stockPage = readFileSync(page, 'utf8')
  const oldBody = '  return (\n    <div className="space-y-4">'
  if (stockPage.split(oldBody).length !== 2) throw new Error('Unexpected stock draft page')
  writeFileSync(
    page,
    `import { createHash } from 'node:crypto'
import { FixturePublicationControl, type PublicationState } from '@/services/authoring/first-publication-browser-control'
import { matchCleanPublicationDraftBody } from '@/services/authoring/first-publication-v2-census'
import { publishFirstScenarioDraftV2, reviewFirstScenarioDraftV2 } from '@/services/test-case/test-case-service'
` +
      stockPage.replace(
        oldBody,
        `
  const review = draft && selectedSuite && draft.content.steps.length === 2 &&
    matchCleanPublicationDraftBody(JSON.stringify(draft.content))
    ? await reviewFirstScenarioDraftV2({
        projectId: project.id, draftId: draft.id, draftVersion: draft.version, suiteId: selectedSuite.id,
      })
    : null
  const requestId = review && createHash('sha256').update(JSON.stringify(review)).digest('hex')
  async function publish(): Promise<PublicationState> {
    'use server'
    if (!review || !requestId) return { outcome: 'refused' }
    await requireActiveProjectForMutation(review.projectId)
    try {
      return await publishFirstScenarioDraftV2({ ...review, requestId })
    } catch (error) {
      console.error('Fixture publication check', error)
      return { outcome: 'refused' }
    }
  }
  return (
    <div className="space-y-4">
      {review && <FixturePublicationControl publish={publish} />}`,
      ),
  )
  mkdirSync('.appraise', { mode: 0o700 })
} else {
  const { binding, dependencies } = measureFixtureInstallation(root)
  function treeHash(directory) {
    function collect(path) {
      return readdirSync(path, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))
        .flatMap(entry => {
          const child = join(path, entry.name)
          if (entry.isDirectory()) return collect(child)
          if (!entry.isFile()) throw new Error('Unmeasured compiled runtime entry')
          return [[child, sha256(readFileSync(child))]]
        })
    }
    return sha256(JSON.stringify(collect(directory)))
  }
  Object.assign(binding, {
    packaging: 'unpacked-lockfile-installation/v1',
    fixtureOverlaySha256: sha256(readFileSync(join(fixture, 'appraise-first-publication-browser-overlay.tgz'))),
    nextServerSha256: treeHash('.next/server'),
    compiledCucumberSha256: treeHash('packages/cucumber-runtime/dist'),
    packageSha256: sha256(readFileSync(join(fixture, 'appraise-first-publication-candidate.tgz'))),
    runtime: Object.fromEntries(
      ['BUILD_ID', 'required-server-files.json', 'server/app-paths-manifest.json'].map(file => [
        file,
        sha256(readFileSync(join('.next', file))),
      ]),
    ),
    rehearsalSha256: sha256(readFileSync('scripts/tests/first-publication-browser-install.mjs')),
  })
  const anchorPath = join(fixture, 'fixture-anchor.pem')
  const manifestPath = join(fixture, 'install-manifest.json')
  const signaturePath = join(fixture, 'install-manifest.sig')
  if (process.argv[2] === 'sign') {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const manifest = Buffer.from(
      canonicalReleaseManifest({
        version: 1,
        purpose: 'appraisejs-publishing-release/v1',
        keyId: 'sha256:' + sha256(publicKey.export({ type: 'spki', format: 'der' })),
        binding,
        dependencies,
      }),
    )
    writeFileSync(anchorPath, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx', mode: 0o600 })
    writeFileSync(manifestPath, manifest, { flag: 'wx', mode: 0o600 })
    writeFileSync(
      signaturePath,
      sign(null, Buffer.concat([Buffer.from('APPRAISEJS-PUBLISHING-RELEASE-V1\n'), manifest]), privateKey),
      { flag: 'wx', mode: 0o600 },
    )
    console.log(
      JSON.stringify({ packageSha256: binding.packageSha256, manifestSha256: sha256(manifest), binding, dependencies }),
    )
  } else if (process.argv[2] === 'verify') {
    const manifest = readFileSync(manifestPath)
    const result = inspectReleaseSignature(
      manifest,
      readFileSync(signaturePath),
      readFileSync(anchorPath),
      binding,
      dependencies,
    )
    if (result.status !== 'verified') throw new Error(result.code)
    console.log(
      JSON.stringify({ releaseManifestDigest: sha256(manifest), artifactCustodyDigest: binding.artifactCustody }),
    )
  } else {
    throw new Error('Expected overlay, sign, or verify')
  }
}
