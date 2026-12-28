// How many `guarded` calls (paths.ts) have no answer yet. A leaf, so the page's synchronous files can ask without
// loading what paths.ts stands on.

let count = 0

export const unansweredCalls = {
  get count (): number { return count },
  began: (): void => { count += 1 },
  ended: (): void => { count -= 1 }
}
