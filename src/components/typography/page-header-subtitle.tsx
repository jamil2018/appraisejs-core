import React from 'react'

const HeaderSubtitle = ({ children }: { children: React.ReactNode }) => {
  return <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-muted-foreground">{children}</p>
}

export default HeaderSubtitle
