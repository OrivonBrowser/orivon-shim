// How a Worker that was given the window part (window-part.ts says when) puts it in place. Where the script has no part
// before it, there is nothing to do.

import { given } from '../wasix/kernel/window/given.js'

interface Scope {
  __orivonWindowPart?: (from: typeof given) => unknown
  __orivonWindows?: unknown
}

export function installWindowPart (scope: Scope = globalThis as Scope): void {
  const make = scope.__orivonWindowPart
  if (make !== undefined) scope.__orivonWindows ??= make(given)
}
