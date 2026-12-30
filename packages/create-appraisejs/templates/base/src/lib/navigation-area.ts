import { journeyStudioEnabled } from './journey-studio'

export type NavigationArea = 'chats' | 'workspace' | 'actions' | 'integrations' | 'studio' | 'settings'

export function currentNavigationArea(pathname: string): NavigationArea {
  const segment = pathname.split('/')[1]
  if (!segment || segment === 'quality-journeys' || segment === 'conversations') return 'chats'
  if (journeyStudioEnabled && segment === 'studio') return 'studio'
  if (segment === 'actions') return 'actions'
  if (segment === 'collaboration') return 'integrations'
  if (segment === 'settings' || segment === 'help' || segment === 'environments') return 'settings'
  return 'workspace'
}
