// `gc()` of `--expose-gc`: a program that calls it goes on, and the engine collects when it wants to.

function gc (options?: unknown): Promise<void> | undefined {
  return (options as { execution?: unknown } | null | undefined)?.execution === 'async' ? Promise.resolve() : undefined
}

/** Whether a flag, or one of `NODE_OPTIONS`'s or `v8.setFlagsFromString`'s, is `--expose-gc` in either spelling. */
export function asksForGc (flags: readonly string[]): boolean {
  return flags.some((flag) => /^--expose[-_]gc$/.test(flag))
}

/** Gives `scope` the global, where it has none. */
export function exposeGc (scope: object): void {
  if (!('gc' in scope)) Object.defineProperty(scope, 'gc', { value: gc, configurable: true, writable: true })
}
