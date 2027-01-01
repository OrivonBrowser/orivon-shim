// The pages of other sites a session shows now, so that a proxy set after one was shown can still take it down
// (`shown-page.ts`, `webview-guests.ts`), and what else must hear of it (a context, `context-page.ts`). Each is asked as
// `setProxy` resolves and decides for itself.

const watched = new WeakMap<object, Set<() => void>>()
const others = new WeakMap<object, Set<() => void>>()

function watch (map: WeakMap<object, Set<() => void>>, session: unknown, check: () => void): () => void {
  if (typeof session !== 'object' || session === null) return () => {}
  const checks = map.get(session) ?? new Set()
  map.set(session, checks)
  checks.add(check)
  return () => { checks.delete(check) }
}

/** Calls `check` whenever `session` takes a proxy, until the returned function is called, for a page of another site shown. */
export const watchShown = (session: unknown, check: () => void): () => void => watch(watched, session, check)

/** As `watchShown`, for what is no page of another site, which `hasShown` is not to count. */
export const watchProxy = (session: unknown, check: () => void): () => void => watch(others, session, check)

/** Whether `session` has shown a page of another site in this run. */
export const hasShown = (session: object): boolean => watched.has(session)

export function sweepShown (session: object): void {
  for (const check of [...watched.get(session) ?? [], ...others.get(session) ?? []]) check()
}
