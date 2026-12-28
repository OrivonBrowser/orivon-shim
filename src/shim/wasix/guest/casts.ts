// A thread's side of the modules call-casts.ts rewrote: it gives each the function that prints what a call converted, and
// empties their caches when a table slot is given another function.

import { CASTS_FORGET, CASTS_HOOK, CASTS_LINES } from '../call-casts.js'
import { castLine } from '../casts-choice.js'
import type { FunctionType } from '../module-info.js'

/** A module that imports `env.say (i32)` and exports it again: a table takes a function of wasm, not one of JavaScript. */
const HOOK = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 0x60, 1, 0x7f, 0, 2, 11, 1, 3, 101, 110, 118, 3, 115, 97, 121, 0, 0, 7, 7, 1, 3, 115, 97, 121, 0, 0])

const caches = new WeakMap<WebAssembly.Table, Array<() => void>>()
const told = new Set<string>()

/** Call once for each instance of a module that may have been rewritten; `table` is the one it calls through. */
export function armCasts (wasm: typeof WebAssembly, module: WebAssembly.Module, instance: WebAssembly.Instance, table: WebAssembly.Table | undefined): void {
  const forget = instance.exports[CASTS_FORGET]
  if (table !== undefined && typeof forget === 'function') {
    const all = caches.get(table) ?? []
    all.push(forget as () => void)
    caches.set(table, all)
  }
  const hook = instance.exports[CASTS_HOOK] as WebAssembly.Table | undefined
  if (hook === undefined) return
  // Read when the first call is converted: a large program's list takes a thread longer than the rest of its start.
  let lines: { readonly types: FunctionType[], readonly pairs: number[] } | undefined
  const say = (at: number): void => {
    const { types, pairs } = lines ??= JSON.parse(new TextDecoder().decode(wasm.Module.customSections(module, CASTS_LINES)[0]))
    const line = castLine(types[pairs[2 * at] as number] as FunctionType, types[pairs[2 * at + 1] as number] as FunctionType)
    if (told.has(line)) return
    told.add(line)
    console.warn(`orivon WASIX host: ${line}`)
  }
  hook.set(0, new wasm.Instance(new wasm.Module(HOOK), { env: { say } }).exports['say'] as unknown as null)
}

export function forgetCasts (table: WebAssembly.Table): void {
  for (const forget of caches.get(table) ?? []) forget()
}
