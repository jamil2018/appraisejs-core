// A route is a read candidate only. Do not follow action links, including
// GET endpoints like logout or delete, even when mentioned in the brief.
export function readingPath(path: string) {
  const tokens = path
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z]+/)
  return (
    !tokens.some(word =>
      /^(?:delete|remove|logout|logoff|reset|submit|create|update|cancel|unsubscribe|subscribe|confirm|purchase|signout|destroy|approve|revoke|disable|enable|invite|send|add|join|leave|accept|reject|export|download|redirect|callback|grant|transfer|buy|pay|mutate|toggle|api|edit|write|save|clear|like|follow|unfollow|activate|deactivate|verify|redeem|archive|restore)$/.test(
        word,
      ),
    ) && !/(?:sign|log)[_-]?(?:out|off)/i.test(path)
  )
}
