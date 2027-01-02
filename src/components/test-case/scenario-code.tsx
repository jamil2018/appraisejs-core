const keywordLine =
  /^(\s*)(Feature:|Background:|Scenario Outline:|Scenario:|Examples:|Given|When|Then|And|But)(?=\s|$)(.*)$/

/** A read-only scenario, with its Gherkin keywords in colour. */
export function ScenarioCode({ scenario }: { scenario: string }) {
  return (
    <pre
      role="region"
      aria-label="Scenario"
      className="h-[200px] overflow-y-auto whitespace-pre-wrap rounded border border-border bg-muted p-3 font-mono text-sm [overflow-wrap:anywhere]"
      tabIndex={0}
    >
      {scenario.split('\n').map((line, index) => {
        const [, indent, keyword, rest] = keywordLine.exec(line) ?? []
        return (
          <span key={index} className="block min-h-[1lh]">
            {keyword ? (
              <>
                {indent}
                <span className="font-semibold text-primary">{keyword}</span>
                {rest}
              </>
            ) : (
              line
            )}
          </span>
        )
      })}
    </pre>
  )
}
