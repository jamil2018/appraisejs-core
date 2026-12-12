export const chatReplyModels = [
  { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
  { value: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
] as const

// Account membership is checked again at dispatch. Exclude specialized non-chat endpoints.
export function isChatGptReplyModel(value: string) {
  return (
    /^gpt-\d+(?:\.\d+)?[a-z]?(?:-[a-z0-9]+)*$/.test(value) &&
    !/(?:^|-)(?:audio|realtime|transcribe|tts|image|search|embedding|moderation)(?:-|$)/.test(value)
  )
}

export function chatGptModelLabel(value: string) {
  return value.replace(/^gpt-/, 'GPT-').replace(/-([a-z])/g, (_, letter: string) => ' ' + letter.toUpperCase())
}
