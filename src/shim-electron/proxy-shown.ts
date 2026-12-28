// The pages of other sites a session shows now, so that a proxy set after one was shown can still take it down
// (`shown-page.ts`, `webview-guests.ts`). Each is asked as `setProxy` resolves and decides for itself.

const watched = new WeakMap<object, Set<() => void>>()

/** Calls `check` whenever `session` takes a proxy, until the returned function is called. */
export function watchShown (session: unknown, check: () => void): () => void {
  if (typeof session !== 'object' || session === null) return () => {}
  const checks = watched.get(session) ?? new Set()
  watched.set(session, checks)
  checks.add(check)
  return () => { checks.delete(check) }
}

/** Whether `session` has shown a page of another site in this run. */
export const hasShown = (session: object): boolean => watched.has(session)

export function sweepShown (session: object): void {
  for (const check of [...watched.get(session) ?? []]) check()
}
