// What an enabled hook is told, written as lines a test can compare between Node's `async_hooks` and the shim's.
// Ids are numbered by the order a hook first hears them, so two runs that did the same things read the same, and
// only the resources the scenario made are kept: whatever else the test runner schedules while the hook is enabled
// (its own ticks, timers and I/O) never started inside the scenario and is dropped.

/** The two modules a recording can run over: Node's own and the shim's. */
export interface HooksModule {
  createHook: (callbacks: {
    init?: (asyncId: number, type: string, triggerAsyncId: number, resource: object) => void
    before?: (asyncId: number) => void
    after?: (asyncId: number) => void
    destroy?: (asyncId: number) => void
    promiseResolve?: (asyncId: number) => void
  }) => { enable: () => { disable: () => unknown } }
  executionAsyncId: () => number
  triggerAsyncId: () => number
  executionAsyncResource: () => object
}

/** One turn of the event loop: Node's `destroy` calls come from the check phase that a `setImmediate` made before them reaches, and the shim's from a microtask. */
const turn = async (): Promise<void> => { await new Promise<void>((resolve) => { setImmediate(resolve) }) }

/** What the last recording's scenario made, kept reachable until the next recording starts: a resource nothing holds is destroyed by the collector, in one run and not the other. */
const retained: unknown[] = []

/** `Timeout`, `Immediate`, `Object` (a tick), `AsyncResource` (a microtask or a resource): the class a hook is handed. */
const shape = (resource: object): string => resource.constructor.name

/**
 * Runs `scenario`, which schedules and runs what it wants, with a hook enabled, and answers one line per event. A scenario
 * that has work left after it returns takes a `done` argument and calls it from its last callback, and the recording ends one
 * turn of the loop after that (for `destroy`); a scenario that is all synchronous hands back what it made, which stays reachable
 * until the recording ends. So the lines never depend on how long the loop takes, as a fixed wait would. Each line reads
 * `init <type> #1 trigger=outer resource=Timeout`, `before #1 exec=#1 trigger=outer resource=Timeout`, `after #1 ...`,
 * `destroy #1`, `promiseResolve promise-1`.
 * A resource of type PROMISE is named `promise-<n>` so a caller can leave them out.
 */
export async function recordEvents (api: HooksModule, scenario: (done: () => void) => unknown): Promise<string[]> {
  // Vitest puts back, a tick after each call to its runner, the `process.nextTick` it found, which would undo the
  // wrappers a hook installs in that tick: one turn of the loop lets it pass.
  await turn()
  retained.length = 0
  // Made before the hook is enabled, so no promise of the harness is part of the recording.
  let finish!: () => void
  const finished = new Promise<void>((resolve) => { finish = resolve })
  const names = new Map<number, string>()
  const lines: string[] = []
  let running = true
  let others = 0
  let promises = 0
  const nameOf = (id: number): string => names.get(id) ?? 'outer'
  const hook = api.createHook({
    init (asyncId, type, triggerAsyncId, resource) {
      if (!running && !names.has(triggerAsyncId)) return
      names.set(asyncId, type === 'PROMISE' ? `promise-${++promises}` : `#${++others}`)
      lines.push(`init ${type} ${nameOf(asyncId)} trigger=${nameOf(triggerAsyncId)} resource=${shape(resource)}`)
    },
    before (asyncId) {
      if (names.has(asyncId)) lines.push(`before ${nameOf(asyncId)} exec=${nameOf(api.executionAsyncId())} trigger=${nameOf(api.triggerAsyncId())} resource=${shape(api.executionAsyncResource())}`)
    },
    after (asyncId) {
      if (names.has(asyncId)) lines.push(`after ${nameOf(asyncId)} exec=${nameOf(api.executionAsyncId())}`)
    },
    destroy (asyncId) {
      if (names.has(asyncId)) lines.push(`destroy ${nameOf(asyncId)}`)
    },
    promiseResolve (asyncId) {
      if (names.has(asyncId)) lines.push(`promiseResolve ${nameOf(asyncId)}`)
    }
  }).enable()
  try {
    const made = scenario(finish)
    running = false
    if (scenario.length > 0) await finished
    await turn()
    retained.push(made)
  } finally {
    hook.disable()
  }
  return lines
}

/** The lines of a recording that are not about a promise. */
export const withoutPromises = (lines: readonly string[]): string[] => lines.filter((line) => !line.includes('promise-'))

/**
 * What two recordings must share when `destroy` arrives from a different turn of the loop: the lines that are not
 * `destroy` in their order, and every resource's own lines (init, before and after, destroy last) in theirs.
 */
export function summary (lines: readonly string[]): { order: string[], perResource: Record<string, string[]> } {
  const perResource: Record<string, string[]> = {}
  for (const line of lines) {
    const name = /(?:^|\s)(#\d+|promise-\d+)/.exec(line)?.[1] ?? line
    ;(perResource[name] ??= []).push(line)
  }
  return { order: lines.filter((line) => !line.startsWith('destroy')), perResource }
}

/** True when every `destroy` line of `lines` comes after the last `after` of the same resource. */
export function destroysCameLast (lines: readonly string[]): boolean {
  return lines.every((line, at) => {
    if (!line.startsWith('destroy ')) return true
    const name = line.slice('destroy '.length)
    return !lines.slice(at + 1).some((later) => later.startsWith(`after ${name} `) || later === `after ${name}`)
  })
}
