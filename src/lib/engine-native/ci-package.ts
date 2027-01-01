import { createHash } from 'node:crypto'
import { requiresReviewedDownloadScope } from './native-reviewed-download'
import { nativeCiIdentityEnvironment, type NativeCiIdentityApproval } from './native-ci-identity-review'
import { zipBuffer } from '@/lib/zip-buffer'
import { nativeArtifactFiles, nativeArtifactJson, type SealedNativeArtifact } from './artifact'

/** Add the CI wrapper outside the retained executable tree. No generator is called,
 * and the exact standard engine package is copied without modification. */
export function nativeCiPackageFiles(
  retained: SealedNativeArtifact,
  {
    allowDataChanges = false,
    identityApproval,
  }: { allowDataChanges?: boolean; identityApproval?: NativeCiIdentityApproval } = {},
) {
  const { artifact, artifactHash } = retained
  const identity = nativeCiIdentityEnvironment(retained, identityApproval)
  if (identity && !allowDataChanges) throw Error('Protected CI package requires separate data-changing approval.')
  const suffix = artifactHash.slice(7)
  if (!/^[a-f0-9]{64}$/.test(suffix)) throw Error('Invalid retained native source.')
  const id = 'native-' + artifact.engine + '-' + suffix
  const directory = 'appraise-tests/' + id
  const manifest = '.github/appraise-source/' + id + '.sha256'
  const workflowPath = '.github/workflows/appraise-' + id + '.yml'
  const files = nativeArtifactFiles({
    projectId: artifact.projectId,
    engine: artifact.engine,
    artifactHash,
    artifactJson: nativeArtifactJson(retained),
  })
  const packagePaths = files.map(file => ({ name: directory + '/' + file.path, bytes: file.bytes }))
  const hashes = files.map(file => file.hash.slice(7) + '  ' + directory + '/' + file.path).join('\n') + '\n'
  // Pin the inventory in the reviewed workflow, outside of the copied test tree.
  // Auto-discovery must never see a second test, a symlink or an extra runner configuration.
  const manifestHash = createHash('sha256').update(hashes).digest('hex')
  const verify = `set -euo pipefail
node --input-type=commonjs <<'VERIFY'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
for (const dir of ['.github', '.github/appraise-source', 'appraise-tests', '${directory}']) {
  assert(fs.lstatSync(dir).isDirectory(), 'Expected a directory without symlinks')
}
assert(fs.lstatSync('${manifest}').isFile(), 'Expected a regular source manifest')
const manifest = fs.readFileSync('${manifest}')
assert.equal(createHash('sha256').update(manifest).digest('hex'), '${manifestHash}', 'Source manifest changed')
const expected = new Set(manifest.toString().trimEnd().split('\\n').map(row => row.slice(66)))
function check(dir) {
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    const path = dir + '/' + entry.name
    if (entry.isDirectory()) check(path)
    else assert(entry.isFile() && expected.delete(path), 'Unexpected native source entry: ' + path)
  }
}
check('${directory}')
assert.equal(expected.size, 0, 'Missing native source files')
VERIFY
sha256sum --check --strict ${manifest}`
  const selenium = artifact.engine === 'selenium'
  const ownedDownload = requiresReviewedDownloadScope(artifact.stepMappings.map(step => step.action.id))
  const reportPath = selenium ? directory + '/native-report.json' : directory + '/test-results/report.json'
  const secretStepEnv = identity
    ? '        env:\n' + identity.envLines.map(line => '          ' + line).join('\n') + '\n'
    : ''
  const targetGuard = identity
    ? `      - name: Require exact reviewed protected target
        env:
          APPRAISE_REVIEWED_BASE_URL: ${JSON.stringify(identity.baseUrl)}
        run: node -e 'if(new URL(process.env.APPRAISE_BASE_URL).href!==process.env.APPRAISE_REVIEWED_BASE_URL)process.exit(1)'
`
    : ''
  const workflow = `# Copy of the retained ${artifact.engine} package, not a compiled export.
name: Appraise ${artifact.engine} ${suffix.slice(0, 12)}
on:
  workflow_dispatch:
    inputs:
      base_url:
        description: ${identity ? 'Exact reviewed owned fixture URL' : ownedDownload ? 'Owned HTTP IPv4 loopback fixture origin and port (no credentials)' : 'Authorized test environment URL (no credentials)'}
        required: true
        type: string
${
  allowDataChanges
    ? `      allow_data_changes:
        description: I approve this reviewed suite changing the selected test environment
        required: true
        default: false
        type: boolean
`
    : ''
}permissions:
  contents: read
jobs:
  native-tests:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    defaults:
      run:
        shell: bash
        working-directory: ${directory}
    env:
      APPRAISE_BASE_URL: \${{ inputs.base_url }}
      APPRAISE_ALLOW_CHANGES: '${allowDataChanges ? '${{ inputs.allow_data_changes }}' : 'false'}'
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: '22'
      - name: Verify exact reviewed source
        working-directory: .
        run: |
          ${verify.replaceAll('\n', '\n          ')}
${
  allowDataChanges
    ? `      - name: Require explicit data-changing execution approval
        run: test "$APPRAISE_ALLOW_CHANGES" = true
`
    : ''
}${
    ownedDownload
      ? `      - name: Require owned HTTP loopback download target
        run: node -e 'const u=new URL(process.env.APPRAISE_BASE_URL);if(u.protocol!=="http:"||u.hostname!=="127.0.0.1"||!u.port||u.pathname!=="/"||u.search||u.hash||u.username||u.password)process.exit(1)'
`
      : ''
  }${targetGuard}      - run: npm ci --include=dev --ignore-scripts
${
  selenium
    ? `      - name: Require native Chrome and ChromeDriver
        run: |
          set -euo pipefail
          echo "CHROME_BIN=$(command -v google-chrome)" >> "$GITHUB_ENV"
          echo "CHROMEDRIVER_PATH=$(command -v chromedriver)" >> "$GITHUB_ENV"
      - name: Execute reviewed native source
${secretStepEnv}        run: |
          set -o pipefail
          npm test --silent | tee native-report.json
`
    : `      - run: npx --no-install playwright install --with-deps chromium
      - name: Execute reviewed native source
${secretStepEnv}        run: npm test
`
}      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: appraise-${artifact.engine}-${suffix.slice(0, 12)}-report
          path: ${reportPath}
          if-no-files-found: warn
          retention-days: 7
`
  const readme = `# AppraiseJS native ${artifact.engine} CI package

This is the exact retained executable package, plus a separate manual GitHub Actions workflow. Source identity: ${artifact.executableHash}.

Copy these files into a clean review branch of your authorized test repository. Review the diff and run the unchanged native package locally before merging:

\`\`\`bash
${verify}
cd ${directory}
npm ci --include=dev --ignore-scripts
${selenium ? 'export CHROME_BIN="$(command -v google-chrome)" CHROMEDRIVER_PATH="$(command -v chromedriver)"' : 'npx --no-install playwright install chromium'}
APPRAISE_BASE_URL=${identity ? identity.baseUrl : ownedDownload ? 'http://127.0.0.1:YOUR_TEST_PORT' : 'https://YOUR-AUTHORIZED-TEST-ENVIRONMENT'} ${allowDataChanges ? 'APPRAISE_ALLOW_CHANGES=true ' : ''}npm test
\`\`\`

The local CLI is the immediate pre-merge proof. GitHub manual dispatch requires the new workflow file to be present on the repository default branch before it can run (see [GitHub manual workflow instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)). Do not merge solely to get an initial test result. After normal review and workflow registration, select the intended ref and explicitly dispatch with the URL of an environment you are permitted to test. It does not use AppraiseJS, Cucumber, an AI provider, or an export-time compiler. It does not include environment credentials. Do not add credentials to the URL. The portable runner executes in the CI environment; it is not the managed AppraiseJS browser permission sandbox. Its native report can contain information about the page under test; review the visibility of the repository and Actions artifacts before dispatching.


${allowDataChanges ? 'This package includes a data-changing suite. Run it only on an explicitly authorized environment, and set the manual workflow input **allow_data_changes** to true only after reviewing the effects. The workflow fails rather than reporting skipped tests as a successful run if approval is absent.\n' : ''}
${ownedDownload ? 'Reviewed file Assertions require a fixture you own on an explicit HTTP IPv4 loopback origin. The sealed native source activates the reviewed same-origin read-only policy and retains bounded staged bytes; arbitrary remote downloads are not admitted.\n' : ''}${identity ? 'Protected CI secret values are never included. For local CLI replay, privately set each runtime identity variable and the public approval environment fields from the generated workflow, using the identity-reference manifest. Do not paste values into shell history or source. Configure these named repository secrets: ' + identity.aliases.join(', ') + '. Supply the exact reviewed owned fixture on the CI runner. Secret references are exposed only to the final native execution step.\n' : ''}The workflow verifies the copied source bytes before installing the pinned dependencies and runs the standard engine command. A changed source file fails the identity check: prepare and review a new AppraiseJS revision rather than changing this manifest to conceal a modification.
`
  return [
    ...packagePaths,
    { name: manifest, bytes: Buffer.from(hashes) },
    { name: workflowPath, bytes: Buffer.from(workflow) },
    ...(identity
      ? [{ name: 'appraise-ci-' + id + '-identity-references.json', bytes: Buffer.from(identity.mappingJson) }]
      : []),
    { name: 'appraise-ci-' + id + '.md', bytes: Buffer.from(readme) },
  ]
}

export async function zipNativeCiPackage(
  retained: SealedNativeArtifact,
  options?: { allowDataChanges?: boolean; identityApproval?: NativeCiIdentityApproval },
) {
  return zipBuffer(
    nativeCiPackageFiles(retained, options).map(file => ({ ...file, date: new Date('2000-01-01T00:00:00Z') })),
    { store: true, forceLocalTime: false },
  )
}
