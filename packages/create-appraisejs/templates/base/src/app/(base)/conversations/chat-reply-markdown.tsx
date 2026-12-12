import { micromark } from 'micromark'

export function ChatReplyMarkdown({ text }: { text: string }) {
  // micromark escapes raw HTML by default. Provider text cannot add links or load resources.
  const html = micromark(text, {
    extensions: [{ disable: { null: ['labelStartImage', 'labelStartLink', 'autolink'] } }],
  })

  return (
    <div
      className="max-w-prose space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere] [&_blockquote]:border-l [&_blockquote]:pl-3 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_ul]:list-disc"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
