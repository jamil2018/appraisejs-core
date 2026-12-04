import { createHash } from 'node:crypto'

export const cleanProfileColumnsSql = `
  SELECT s.name AS model, c.name AS field
  FROM sqlite_schema s, pragma_table_xinfo(s.name) c
  WHERE s.type = 'table' AND s.name NOT GLOB 'sqlite_*' AND s.name <> '_prisma_migrations'
  ORDER BY s.name, c.name LIMIT 8193
`

const storageTables = ['FirstPublicationProofV2', 'ScenarioDraftPublicationReceiptV2']

export function createCleanProfileReader(bytes) {
  const profile = JSON.parse(bytes.toString('utf8'))
  const cleanProfileDigest = createHash('sha256').update(bytes).digest('hex')

  function matchCleanProfile(columns, storageVersion = 1) {
    if (profile.version !== 2 || columns.length > 8192) throw new Error('Invalid clean-profile census')
    const actual = new Map()
    for (const { model, field } of columns) {
      const fields = actual.get(model) ?? new Set()
      if (fields.has(field)) throw new Error('Duplicate clean-profile column')
      fields.add(field)
      actual.set(model, fields)
    }
    const reviewed = new Map(Object.entries(profile.tables))
    if (storageVersion === 2) {
      for (const name of storageTables) reviewed.set(name, ['must-be-empty', 'targetProjectId'])
    }
    const scopeFields = ['journeyId', 'targetProjectId']
    const missingTables = [...reviewed.keys()].filter(model => !actual.has(model))
    const unknownTables = [...actual.keys()].filter(model => !reviewed.has(model))
    const scopeDrift = []
    for (const [model, [, ...fields]] of reviewed) {
      for (const field of scopeFields) {
        if (fields.includes(field) !== Boolean(actual.get(model)?.has(field))) scopeDrift.push({ model, field })
      }
    }
    const missingReferences = []
    let referenceCount = 0
    for (const [kind, rows] of Object.entries(profile.referenceFields)) {
      for (const [model, ...fields] of rows) {
        for (const field of fields) {
          referenceCount++
          if (!actual.get(model)?.has(field)) missingReferences.push({ model, field, kind })
        }
      }
    }
    return {
      version: 2,
      profileDigest: cleanProfileDigest,
      exact: !missingTables.length && !unknownTables.length && !scopeDrift.length && !missingReferences.length,
      missingTables,
      unknownTables,
      scopeDrift,
      missingReferences,
      counts: {
        tables: actual.size,
        journeyId: [...actual.values()].filter(fields => fields.has('journeyId')).length,
        targetProjectId: [...actual.values()].filter(fields => fields.has('targetProjectId')).length,
        referenceFields: referenceCount,
      },
      mustBeEmpty: [...reviewed].filter(([, [policy]]) => policy === 'must-be-empty').map(([model]) => model),
    }
  }

  function cleanProfilePresenceSql(model) {
    if (profile.tables[model]?.[0] !== 'must-be-empty' && !storageTables.includes(model))
      throw new Error('Unreviewed absence query')
    return 'SELECT EXISTS(SELECT 1 FROM "' + model.replaceAll('"', '""') + '") AS present'
  }

  return { cleanProfileDigest, matchCleanProfile, cleanProfilePresenceSql }
}
