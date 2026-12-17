import { workspaceTitle } from '@/lib/conversation/workspace-title'
export function journeyDisplayTitle(requirement: string) {
  return workspaceTitle(requirement, 'Quality Journey')
}
