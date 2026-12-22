// `process.exit` in an app's main: Electron ends the app, so here it goes to `app.exit`. A tab's page has no process to
// end, and its `reallyExit` throws; the throw that follows `app.exit` only keeps the code after the call from running.

import type { RealmGlobal } from './seams.js'

/** What is thrown after the app has been told to end, so nothing shows it as an error. */
export class ProcessExited extends Error {
  override readonly name = 'ProcessExited'
}

interface Ends { end?: (code: number | null) => never }

/** Has the realm's `process.exit` end the app through `exit`. A realm with no `process`, or one that ends by itself, is left. */
export function exitWithApp (global: RealmGlobal, exit: (code: number) => void): void {
  const view = global as unknown as { process?: { reallyExit?: Record<symbol, Ends | undefined> }, addEventListener?: (type: string, listener: (event: any) => void) => void }
  const host = view.process?.reallyExit?.[Symbol.for('orivon.process.host')]
  if (host === undefined || host.end !== undefined) return
  host.end = (code) => {
    exit(code ?? 0)
    throw new ProcessExited()
  }
  for (const [type, field] of [['error', 'error'], ['unhandledrejection', 'reason']] as const) {
    view.addEventListener?.(type, (event) => { if (event[field] instanceof ProcessExited) event.preventDefault() })
  }
}
