import type { ProjectChatTools } from './project-chat-tools'

// No arguments, external effects, review cards or dependencies between these reads.
const descriptions = new Map([
  ['saved_scenario_inventory', 'saved scenario count, without names'],
  ['latest_saved_report', 'latest report'],
  ['recent_run_outcomes', 'recent run outcomes'],
  ['read_studio_inventory', 'Studio inventory'],
])

export function independentProjectReads(tools: ProjectChatTools) {
  return tools.definitions.flatMap(({ name }) => {
    const label = descriptions.get(name)
    return label && tools.capabilities.some(c => c.name === name && c.kind === 'read') ? [{ name, label }] : []
  })
}
