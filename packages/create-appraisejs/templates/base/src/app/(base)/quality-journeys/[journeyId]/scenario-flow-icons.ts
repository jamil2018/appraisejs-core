import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  Braces,
  Camera,
  CircleCheck,
  Compass,
  Database,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Heading,
  Keyboard,
  Layers3,
  Link2,
  ListFilter,
  LogIn,
  LogOut,
  MessageSquare,
  Monitor,
  MousePointer2,
  MousePointerClick,
  Move,
  Network,
  RotateCw,
  ScanText,
  ShieldCheck,
  SquareCheck,
  Terminal,
  TextCursorInput,
  Timer,
  Upload,
} from 'lucide-react'

export const scenarioFlowIcons = {
  step: Layers3,
  operation: Braces,
  navigate: Compass,
  reload: RotateCw,
  back: ArrowLeft,
  forward: ArrowRight,
  signIn: LogIn,
  signOut: LogOut,
  input: TextCursorInput,
  keyboard: Keyboard,
  clear: Eraser,
  click: MousePointerClick,
  hover: MousePointer2,
  drag: Move,
  scroll: ArrowDownUp,
  select: ListFilter,
  toggle: SquareCheck,
  assertion: CircleCheck,
  auth: ShieldCheck,
  url: Link2,
  title: Heading,
  text: ScanText,
  visible: Eye,
  hidden: EyeOff,
  network: Network,
  wait: Timer,
  storage: Database,
  console: Terminal,
  viewport: Monitor,
  dialog: MessageSquare,
  upload: Upload,
  download: Download,
  screenshot: Camera,
}

export type ScenarioFlowIcon = keyof typeof scenarioFlowIcons

type IconRule = readonly [pattern: RegExp, icon: ScenarioFlowIcon]

function matchIcon(value: string, rules: readonly IconRule[]) {
  return rules.find(([pattern]) => pattern.test(value))?.[1]
}

const assertionRules: readonly IconRule[] = [
  [/\b(?:network|requests?|responses?|http)\b/, 'network'],
  [/\b(?:urls?|route|redirect|address)\b/, 'url'],
  [/\btitle\b/, 'title'],
  [/\b(?:console|logs?)\b/, 'console'],
  [/\b(?:cookies?|storage|persisted)\b/, 'storage'],
  [/\b(?:auth|authentication|authenticated|sign(?:ed)? in|log(?:ged)? in|access|session)\b/, 'auth'],
  [/\b(?:viewport|overflow)\b/, 'viewport'],
  [/\b(?:hidden|invisible|disappear)\b|\bnot visible\b/, 'hidden'],
  [/\b(?:visible|visibility|appears?)\b/, 'visible'],
  [/\b(?:checked|checkbox|toggled)\b/, 'toggle'],
  [/\b(?:text|heading|message|label|value|content)\b/, 'text'],
  [/\b(?:download|downloaded)\b/, 'download'],
]

const stepRules: readonly IconRule[] = [
  [/^(?:sign|log)s? (?:in|on)\b|^authenticates?\b/, 'signIn'],
  [/^(?:sign|log)s? (?:out|off)\b/, 'signOut'],
  [/^(?:reload|refresh)\b/, 'reload'],
  [/^(?:go|navigate) back\b/, 'back'],
  [/^(?:go|navigate) forward\b/, 'forward'],
  [/^(?:capture|take)\b.*\bscreenshot\b/, 'screenshot'],
  [/^(?:open|navigate|visit|load|browse)s?\b/, 'navigate'],
  [/^(?:fill|enter|type|input|paste)s?\b/, 'input'],
  [/^(?:press(?:es)?|holds?|releases?)\b/, 'keyboard'],
  [/^(?:click|tap|double click|right click|submit)s?\b/, 'click'],
  [/^(?:check|uncheck) (?:the )?(?:check ?box|box)\b|^toggle\b/, 'toggle'],
  [/^(?:choose|select|pick)s?\b/, 'select'],
  [/^hover\b/, 'hover'],
  [/^drag\b/, 'drag'],
  [/^(?:scroll|swipe)\b/, 'scroll'],
  [/^(?:upload|attach)\b/, 'upload'],
  [/^download\b/, 'download'],
  [/^waits?\b/, 'wait'],
  [/^clear\b.*\b(?:cookies?|storage|cache)\b|^(?:store|persist|save)\b/, 'storage'],
  [/^clear\b/, 'clear'],
  [/^(?:send|intercept|monitor)\b.*\b(?:network|requests?|responses?|http)\b/, 'network'],
  [/^(?:accept|dismiss|answer)\b.*\b(?:dialog|prompt|alert)\b/, 'dialog'],
  [/^(?:resize|set)\b.*\bviewport\b/, 'viewport'],
]

export function scenarioStepIcon(action: string): ScenarioFlowIcon {
  const text = action
    .toLowerCase()
    .trim()
    .replace(/^(?:given|when|then|and|but)\s+/u, '')
    .replace(/^(?:i|(?:a|the) (?:user|shopper|customer|operator))\s+/u, '')
    .replace(/-/gu, ' ')
  const icon = matchIcon(text, stepRules)
  if (icon) return icon
  if (/^(?:asserts?|checks?|confirms?|ensures?|expects?|validates?|verif(?:y|ies))\b/u.test(text))
    return matchIcon(text, assertionRules) ?? 'assertion'
  return 'step'
}

const operationRules: readonly IconRule[] = [
  [/\bscreenshot\b/, 'screenshot'],
  [/\b(?:downloads?|downloaded)\b/, 'download'],
  [/\bupload\b/, 'upload'],
  [/\b(?:request|response|network)\b/, 'network'],
  [/\b(?:dialog|prompt)\b/, 'dialog'],
  [/\b(?:synchronization|wait|waits)\b/, 'wait'],
  [/\breload\b/, 'reload'],
  [/\bgo back\b/, 'back'],
  [/\bgo forward\b/, 'forward'],
  [/\bviewport\b/, 'viewport'],
  [/\b(?:goto|navigate|navigation|tab|popup)\b/, 'navigate'],
  [/\b(?:cookie|cookies|storage|store|random)\b(?!.*\b(?:fill|input)\b)/, 'storage'],
  [/\bclick\b/, 'click'],
  [/\bhover\b/, 'hover'],
  [/\bdrag\b/, 'drag'],
  [/\bscroll\b/, 'scroll'],
  [/\b(?:check|uncheck)\b/, 'toggle'],
  [/\b(?:choose|select|dropdown|radio)\b/, 'select'],
  [/\bclear\b/, 'clear'],
  [/\b(?:fill|type)\b/, 'input'],
  [/\b(?:keyboard|press)\b/, 'keyboard'],
  [/\b(?:log|console)\b/, 'console'],
  [/\b(?:pointer|mouse)\b/, 'click'],
]

export function scenarioOperationIcon(operationId: string): ScenarioFlowIcon {
  const text = operationId.toLowerCase().replace(/[._-]+/gu, ' ')
  if (/\b(?:assertions?|assert|expect|verify)\b/u.test(text)) return matchIcon(text, assertionRules) ?? 'assertion'
  return matchIcon(text, operationRules) ?? 'operation'
}
