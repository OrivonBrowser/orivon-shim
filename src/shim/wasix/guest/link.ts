// The import object of a program: each function it imports is answered by a part of the guest, or else by a call to the
// kernel, by its name whichever module it is imported from (the WASIX module also serves every function of preview 1).

import { ARENA_IMPORT } from '../arena/layout.js'
import { NO_RESULT, ORIVON, PREVIEW1, SIGNATURES, THREADS, WASIX, WIDE_RESULT, type CallName } from '../abi.js'
import { E } from '../errno.js'
import type { FunctionType } from '../module-info.js'
import { localFunctions } from './local/index.js'
import { byName } from './names.js'
import { direct } from './direct.js'
import { isInvoke, type Invokes } from './exceptions.js'
import { unstable, UNSTABLE } from './local/unstable.js'
import { reentrant } from './reentry.js'
import type { Guest, ImportFunction } from './types.js'

const MODULES: ReadonlySet<string> = new Set([PREVIEW1, WASIX, THREADS, ORIVON])

/** What a program's import named `module.name` is given. */
export type Link = (module: string, name: string, type?: FunctionType) => unknown

export function createLink (guest: Guest, invokes?: Invokes): Link {
  const local = localFunctions(guest)

  const kernelCall = (name: CallName): ImportFunction => {
    const signature = SIGNATURES[name]
    const quiet = NO_RESULT.has(name)
    const wide = WIDE_RESULT.has(name)
    return (...given: never[]) => {
      const args = Array.from(signature, (type, index) => (given[index] as number | bigint | undefined) ?? (type === 'I' ? 0n : 0))
      const result = guest.call(name, ...args)
      return quiet ? undefined : wide ? BigInt(result) : result
    }
  }

  // A function answered here reads and writes the program's memory itself: a bad pointer is its errno, as in the kernel.
  const checked = (fn: ImportFunction): ImportFunction => (...args: never[]) => {
    try {
      return fn(...args)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      // Endless recursion through an import is a RangeError too, and no bad pointer.
      // No regular expression here: compiling one needs the stack that just ran out.
      if (error.message.includes('call stack')) return guest.abort(error)
      return E.MEMVIOLATION
    }
  }

  // Named only if called: a program may import what it never uses.
  const unknown = (module: string, name: string): ImportFunction => () =>
    guest.abort(new Error(`the program called ${module}.${name}, which this host does not have`))

  const link: Link = (module, name, type) => {
    if (module === UNSTABLE) return unstable(guest, name, link(PREVIEW1, name) as ImportFunction)
    if (invokes !== undefined && isInvoke(module, name)) return invokes.importOf(name, type)
    if (!MODULES.has(module)) return unknown(module, name)
    const own = local.get(name)
    // Through reentrant: a stack rewound through a signal handler calls the handler again, not the import's work.
    if (own !== undefined) return typeof own === 'function' && !direct.has(own as Function) ? reentrant(guest, checked(own as ImportFunction)) : own
    return Object.hasOwn(SIGNATURES, name) ? reentrant(guest, kernelCall(name as CallName)) : unknown(module, name)
  }
  return link
}

export function importObject (guest: Guest, link: Link): WebAssembly.Imports {
  const imports = byName<Record<string, unknown>>()
  for (const entry of guest.run.info.imports) {
    const module = imports[entry.module] ??= byName()
    if (entry.kind === 'memory') module[entry.name] = entry.name === ARENA_IMPORT.name ? guest.run.arena : guest.run.memory
    else if (entry.kind === 'function') module[entry.name] = link(entry.module, entry.name)
  }
  return imports as WebAssembly.Imports
}
