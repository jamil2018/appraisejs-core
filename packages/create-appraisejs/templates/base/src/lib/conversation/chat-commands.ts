import { journeyStudioEnabled } from '@/lib/journey-studio'

const allCommands = [
  { name: 'scenarios', tool: 'saved_scenario_inventory', label: 'Count saved scenarios' },
  { name: 'report', tool: 'latest_saved_report', label: 'Latest saved report' },
  { name: 'runs', tool: 'recent_run_outcomes', label: 'Recent run outcomes' },
  { name: 'inventory', tool: 'read_studio_inventory', label: 'Studio inventory' },
] as const

const commands = allCommands.filter(command => journeyStudioEnabled || command.name !== 'inventory')

export const chatCommandSuggestions = commands.map(({ name, label }) => ({ command: `/${name}`, label }))

/** The commands as a sentence, such as “/scenarios, /report or /runs”. */
export function listChatCommands(suffix = '') {
  const names = commands.map(({ name }) => `/${name}${suffix}`)
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
}

export function parseChatCommand(content: string) {
  const match = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(content.trim())
  if (!match) return undefined
  const command = commands.find(candidate => candidate.name === match[1].toLowerCase())
  if (!command) return undefined
  return { name: command.name, tool: command.tool, question: match[2]?.trim() ?? '' }
}
