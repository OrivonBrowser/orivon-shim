// A classic script that needs something before its first line (the SQLite engine) runs after `load` has settled: the
// bundle leaves the run here (fs/sync-hold.ts), and the runtime waits for it, so the child does not end before its
// program starts and what the program throws ends it as at any first line.

const HELD = Symbol.for('orivon.shim.sync-held')
const SCRIPT_URL = Symbol.for('orivon.shim.script-url')

/** Says where the program's script is served: a classic script cannot ask, and the Worker's `location` is the runtime's blob URL. */
export function programAt (scope: object, url: string): void {
  ;(scope as { [SCRIPT_URL]?: string })[SCRIPT_URL] = url
}

export async function heldProgram (scope: object): Promise<void> {
  const held = (scope as { [HELD]?: Promise<unknown> })[HELD]
  if (held !== undefined) await held
}
