// What reaches a Worker from outside the programs it runs: whoever remembers what files there are hears of it first (wasix/kernel/vfs/seen.ts),
// since it may be how a program learns that somebody else has changed them.

const listeners = new Set<() => void>()

/** Hears of each arrival, before anybody is given it. */
export function onArrival (listener: () => void): void { listeners.add(listener) }

export function arrived (): void { for (const listener of listeners) listener() }

const keepers = new Set<(path: string, mode: number | undefined) => void>()

/** Hears of each path of which this realm comes to know that something is kept beside its bytes, a record or a link, with the mode it says. */
export function onKept (listener: (path: string, mode: number | undefined) => void): void { keepers.add(listener) }

export function kept (path: string, mode?: number): void { for (const keeper of keepers) keeper(path, mode) }
