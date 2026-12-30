// Which functions of a library another module defines before it, where Linux's loader would take the other's for the library's own
// calls too: `kernel/calls/libraries.ts` has the library rewritten for those (interposed.ts).

import { MAIN_HANDLE } from '../../guest/dynamic/log.js'
import { sameType } from '../../guest/dynamic/module-symbols.js'
import { type FunctionType, goesByName, type ModuleInfo } from '../../module-info.js'

/** What the linker and the host's rewriters export for the loader's own use: each module has its own. */
const [CXX, ANY] = [/^_Z/, /^/]
const OWN = /^(__wasm_|__wasix_|__orivon_|asyncify_|__main_|_start$|_initialize$|main$)/

/** A name a module exports: a function's type, or null for data. */
type Name = { readonly type: FunctionType, readonly defined: boolean } | null
type Names = ReadonlyMap<string, Name>

const read = new WeakMap<ModuleInfo, Names>()

function namesOf (info: ModuleInfo): Names {
  let names = read.get(info)
  if (names !== undefined) return names
  const imported = info.imports.filter((entry) => entry.kind === 'function').length
  const found = new Map<string, Name>()
  for (const { name, kind, index } of info.exports) {
    if (OWN.test(name)) continue
    if (kind === 'global') found.set(name, null)
    if (kind === 'function') found.set(name, { type: info.types[info.functions[index] as number] as FunctionType, defined: index >= imported })
  }
  names = found
  read.set(info, names)
  return names
}

/**
 * The functions of `handle` that a module before it in `order` defines, with the same type. The C library is in the program, and on Linux
 * comes after what the program is linked with: of a library that came with it (`linked`) the program defines only C++'s names before.
 * A library linked with -Bsymbolic finds its own data by itself, so its functions stay its own too.
 */
export function interposedNames (handle: number, order: readonly number[], infos: ReadonlyMap<number, ModuleInfo>, linked: boolean): string[] {
  const own = infos.get(handle)
  const before = order.slice(0, Math.max(order.indexOf(handle), 0)).flatMap((other) => {
    const info = infos.get(other)
    return info === undefined ? [] : [{ names: namesOf(info), only: linked && other === MAIN_HANDLE ? CXX : ANY }]
  })
  if (own === undefined || before.length === 0 || !goesByName(own)) return []
  return [...namesOf(own)].flatMap(([name, entry]) => {
    if (entry === null || !entry.defined) return []
    const first = before.find(({ names, only }) => only.test(name) && names.has(name))?.names.get(name)
    return first !== undefined && first !== null && sameType(first.type, entry.type) ? [name] : []
  })
}

/** The functions both the program and one of `libraries` define: the program's own calls of them are direct and stay with its own. */
export function definedByBoth (program: ModuleInfo, libraries: readonly ModuleInfo[]): string[] {
  const own = namesOf(program)
  return libraries.flatMap((library) => [...namesOf(library)].flatMap(([name, entry]) => entry?.defined === true && !name.startsWith('__') && own.get(name)?.defined === true ? [name] : []))
}
