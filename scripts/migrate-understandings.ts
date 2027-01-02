import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import prisma from '../src/config/db-config'
import { activeKnowledge, knowledgeEvidence } from '../src/services/coordinator/project-knowledge-service'
import { featurePathSchema } from '../src/lib/quality-journey/discovery-contracts'
import { persistKnowledge } from '../src/services/coordinator/project-understandings'

const projectId = process.argv[2]
const legacy = z.strictObject({
  projectId: z.string(),
  entries: z
    .array(
      z.strictObject({
        analysisId: z.string(),
        discoveryId: z.string(),
        anchor: z.string(),
        label: z.string().trim().min(1).max(48),
        path: featurePathSchema,
      }),
    )
    .min(1)
    .max(4096),
})

async function migrate() {
  if (!process.env.DATABASE_URL?.startsWith('file:') || !projectId || !/^[a-zA-Z0-9_-]{1,200}$/.test(projectId))
    throw new Error('Supply a SQLite DATABASE_URL and project ID.')
  const file = join(process.cwd(), '.appraisejs', 'understandings', projectId + '.json')
  const input = legacy.parse(JSON.parse(await readFile(file, 'utf8')))
  if (input.projectId !== projectId) throw new Error('Wrong project.')
  await prisma.$transaction(
    async tx => {
      const items = await knowledgeEvidence(projectId, tx)
      const seen = new Set()
      for (const e of input.entries) {
        const matches = items.flatMap(item =>
          item.sources
            .filter(s => s.id === e.analysisId && s.discoveryId === e.discoveryId && s.anchor === e.anchor)
            .map(source => ({ item, source })),
        )
        if (matches.length !== 1 || seen.has(matches[0].source) || matches[0].source.features?.length)
          throw new Error('Missing, duplicate or already mapped source. No changes applied.')
        const { item, source } = matches[0]
        seen.add(source)
        item.label = e.label
        source.features = [{ path: e.path, relationships: [] }]
      }
      await persistKnowledge(tx, projectId, items)
      const stored = await activeKnowledge(projectId, tx)
      if (
        stored.length !== items.length ||
        input.entries.some(
          e =>
            !stored.some(
              item =>
                item.label === e.label &&
                item.sources.some(
                  s =>
                    s.id === e.analysisId &&
                    s.discoveryId === e.discoveryId &&
                    s.anchor === e.anchor &&
                    JSON.stringify(s.features?.[0]?.path) === JSON.stringify(e.path),
                ),
            ),
        )
      )
        throw new Error('Knowledge parity check failed.')
      console.log({ classified: seen.size, items: stored.length, passed: stored.filter(i => i.runs.length).length })
    },
    { timeout: 30000 },
  )
}
migrate()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
