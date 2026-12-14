import { StepIcon } from '@prisma/client'
import {
  ALargeSmall,
  BugPlay,
  Database,
  Download,
  Globe,
  Keyboard,
  MousePointerClick,
  Save,
  Server,
  Upload,
  Loader,
  CheckCheck,
  LucideIcon,
} from 'lucide-react'
import { ReactElement } from 'react'

// Map of component types to StepIcon values
const componentToIconMap = new Map<LucideIcon, StepIcon>([
  [MousePointerClick, 'MOUSE'],
  [Globe, 'NAVIGATION'],
  [Keyboard, 'INPUT'],
  [Download, 'DOWNLOAD'],
  [Server, 'API'],
  [Save, 'STORE'],
  [ALargeSmall, 'FORMAT'],
  [Database, 'DATA'],
  [Upload, 'UPLOAD'],
  [Loader, 'WAIT'],
  [CheckCheck, 'VALIDATION'],
  [BugPlay, 'DEBUG'],
])

// Map of string values to StepIcon values
const stringToIconMap = new Map<string, StepIcon>([
  ['MOUSE', 'MOUSE'],
  ['NAVIGATION', 'NAVIGATION'],
  ['INPUT', 'INPUT'],
  ['DOWNLOAD', 'DOWNLOAD'],
  ['API', 'API'],
  ['STORE', 'STORE'],
  ['FORMAT', 'FORMAT'],
  ['DATA', 'DATA'],
  ['UPLOAD', 'UPLOAD'],
  ['WAIT', 'WAIT'],
  ['VALIDATION', 'VALIDATION'],
  ['DEBUG', 'DEBUG'],
])

export const IconToKeyTransformer = (icon: React.ReactNode | string): StepIcon | undefined => {
  // Handle string input
  if (typeof icon === 'string') {
    return stringToIconMap.get(icon)
  }

  // Handle React component input
  if (!icon || typeof icon !== 'object') return undefined

  // Get the component type from the React element
  const componentType = (icon as ReactElement)?.type
  if (!componentType) return undefined

  // Look up the icon in our map
  return componentToIconMap.get(componentType as LucideIcon)
}
