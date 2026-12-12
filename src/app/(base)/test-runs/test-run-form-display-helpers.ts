import { BrowserEngine } from '@prisma/client'
export { getFieldErrorMessage } from '@/components/form/field-error-message'

export function getBrowserEngineOptions() {
  return [
    { label: 'Chromium', value: BrowserEngine.CHROMIUM },
    { label: 'Firefox', value: BrowserEngine.FIREFOX },
    { label: 'WebKit', value: BrowserEngine.WEBKIT },
  ] as const
}

export const testRunQuickTips = [
  { title: 'Choose tests', description: 'Choose a suite or filter by tags to select scenarios.' },
  { title: 'Name the run', description: 'Use a name that describes what this run checks.' },
  { title: 'Choose an environment', description: 'Confirm where the selected tests will run.' },
  { title: 'Set the worker count', description: 'Use one worker for serial execution.' },
  { title: 'Choose a browser engine', description: 'Select an engine supported by the chosen tests.' },
] as const
