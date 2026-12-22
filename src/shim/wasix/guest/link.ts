// The import object of a program: each function it imports is answered by a part of the guest, or else by a call to the
// kernel, by its name whichever module it is imported from (the WASIX module also serves every function of preview 1).

import { NO_RESULT, PREVIEW1, SIGNATURES, THREADS, WASIX, type CallName } from '../abi.js'
import { localFunctions } from './local/index.js'
import type { Guest, ImportFunction } from './types.js'

const MODULES: ReadonlySet<string> = new Set([PREVIEW1, WASIX, THREADS])

/** What a program's import named `module.name` is given. */
export type Link = (module: string, name: string) => unknown

export function createLink (guest: Guest): Link {
  const local = localFunctions(guest)

  const kernelCall = (name: CallName): ImportFunction => {
    const signature = SIGNATURES[name]
    const quiet = NO_RESULT.has(name)
    return (...given: never[]) => {
      const args = Array.from(signature, (type, index) => (given[index] as number | bigint | undefined) ?? (type === 'I' ? 0n : 0))
      const result = guest.call(name, ...args)
      return quiet ? undefined : result
    }
  }

  // Named only if called: a program may import what it never uses.
  const unknown = (module: string, name: string): ImportFunction => () => {
    throw new Error(`the program called ${module}.${name}, which this host does not have`)
  }

  return (module, name) => {
    if (!MODULES.has(module)) return unknown(module, name)
    const own = local.get(name)
    if (own !== undefined) return own
    return Object.hasOwn(SIGNATURES, name) ? kernelCall(name as CallName) : unknown(module, name)
  }
}

export function importObject (guest: Guest, link: Link): WebAssembly.Imports {
  const imports: Record<string, Record<string, unknown>> = {}
  for (const entry of guest.run.info.imports) {
    const module = imports[entry.module] ??= {}
    if (entry.kind === 'memory') module[entry.name] = guest.run.memory
    else if (entry.kind === 'function') module[entry.name] = link(entry.module, entry.name)
  }
  return imports as WebAssembly.Imports
}
