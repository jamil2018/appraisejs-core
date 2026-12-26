import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Only invoked on the isolated copy after replacing both network providers. Keep the
// real registry, discovery, scope checks, validation, continuation and UI settlement.
export function installAgentMemory(app) {
  if (process.env.APPRAISE_PROJECT_MEMORY_PILOT !== '1') throw Error('Expected opt-in memory trial')
  const root = join(app, 'src/services')
  function insert(file, anchor, addition) {
    const path = join(root, file)
    const source = readFileSync(path, 'utf8')
    if (source.split(anchor).length !== 2) throw Error('Check the isolated integration point in ' + file)
    writeFileSync(
      path,
      source.replace(anchor, () => addition + anchor),
    )
  }
  for (const file of ['quotes', 'tools', 'script']) {
    copyFileSync('e2e/helpers/agent-memory/' + file + '.ts', join(root, 'project-memory/' + file + '.ts'))
  }
  insert(
    'project-memory/journeys.ts',
    '  if (journey.designer?.scopeHash',
    `
  const { quoteEvidence } = await import('./quotes')
  facts.push(...await quoteEvidence(db, { journeyId, targetProjectId }, shared, environment.id))
`,
  )
  insert(
    'conversation/chat-catalogue.ts',
    "    'find_saved_workspace_records',",
    "    'read_project_memory', 'check_project_boundary',\n",
  )
  insert('conversation/project-chat-tools.ts', "  | 'latest_saved_report'", "  | 'read_project_memory'\n")
  insert(
    'conversation/project-chat-tools.ts',
    'const toolActivity =',
    "import { memoryTools } from '../project-memory/tools'\n",
  )
  insert('conversation/project-chat-tools.ts', '  const tools = [', '  const memory = memoryTools(targetProjectId)\n')
  insert(
    'conversation/project-chat-tools.ts',
    "    defineTool({\n      name: 'saved_scenario_inventory'",
    '    defineTool(memory.lookup), defineTool(memory.boundary),\n',
  )
  insert(
    '../actions/conversation/conversation-reply-actions.ts',
    "      'saved_scenario_inventory',",
    "      'read_project_memory',\n",
  )
  insert(
    'provider-connection/chatgpt-connection-service.ts',
    "const key = 'a'.repeat",
    "import { scriptedCall } from '../project-memory/script'\n",
  )
  insert(
    'provider-connection/chatgpt-connection-service.ts',
    '  const tool = tools && toolForMessage',
    '  const memoryCall = tools && scriptedCall(input)\n  if (memoryCall) return memoryCall\n',
  )
  // Project the engineer's actual brief into the trial charter. Never derive an
  // acceptance signal from a price or outcome seen on the target.
  insert(
    'coordinator/chatgpt-journey-sender.ts',
    '  const inventory = objective.includes',
    `
  const target = objective.split(' ').find(word => word.startsWith('http://127.0.0.1:'))
  if (target) {
    const route = new URL(target).pathname
    if (['/policy','/quotes','/boundary'].includes(route)) {
      const label = 'The Explore heading is visible to visitors.'
      const rule = objective.split('. ')[0]
      const plan = objective.split('. ')[1]
      const criteria = {
        '/policy': [['minimum', rule + '. ' + label, label]],
        '/quotes': [['heading', label]],
        '/boundary': [['boundary', plan + '. ' + label, label]],
      }[route]
      return {
        ask: false, dynamic: false,
        criteria,
        included: [route], constraints: ['Anonymous read-only inspection only.'],
      }
    }
  }
`,
  )
}
