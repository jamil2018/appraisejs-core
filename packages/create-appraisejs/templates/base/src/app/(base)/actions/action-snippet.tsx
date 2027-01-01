// Both snippets come from the local display helpers. Render literal text only.
export function ActionSnippet({ code }: { code: string }) {
  const tokens = code.split(/("(?:\\.|[^"\\])*"|[a-zA-Z_$][\w$-]*|\d+)/g)
  return (
    <code>
      {tokens.map((token, i) => {
        if (i % 2 === 0) return token
        let color = ''
        if (token.startsWith('"')) color = 'text-success'
        else if (token === 'const' || token === 'await') color = 'text-violet-300 [.light_&]:text-violet-700'
        else if (tokens[i + 1]?.startsWith('(')) color = 'text-info'
        else if (/^(true|false|\d+)$/.test(token)) color = 'text-warning'
        else if (tokens[i + 1]?.includes(':')) color = 'text-selection'
        return (
          <span key={i} className={color}>
            {token}
          </span>
        )
      })}
    </code>
  )
}
