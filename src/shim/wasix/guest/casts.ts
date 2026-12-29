// A thread's side of the modules call-casts.ts rewrote: it gives each the function that prints what a call converted, makes
// the conversions no branch of the module foresaw (casts-late.ts), and empties their caches when a table slot is given
// another function.

import { CASTS_ADAPTERS, CASTS_FORGET, CASTS_HOOK, CASTS_LINES, CASTS_TYPE_OF } from '../call-casts.js'
import { adapterModule } from '../casts-late.js'
import { castLine, worthSaying, mismatched } from '../casts-choice.js'
import type { FunctionType } from '../module-info.js'

/** A module that imports `env.f` of one type and exports it again: a table takes a function of wasm, not one of JavaScript. */
const hook = (type: number[]): Uint8Array<ArrayBuffer> => new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
  1, type.length + 1, 1, ...type, 2, 9, 1, 3, 101, 110, 118, 1, 102, 0, 0, 7, 5, 1, 1, 102, 0, 0])
const SAY = hook([0x60, 1, 0x7f, 0])
const RESOLVE = hook([0x60, 2, 0x7f, 0x7f, 1, 0x7f])

/** What a rewritten module says of itself: its types, the pairs its branches convert, and the types it knows a slot's function by. */
interface Lines { readonly types: FunctionType[], readonly pairs: number[], readonly typed?: FunctionType[] }

interface Armed {
  readonly instance: WebAssembly.Instance
  readonly forget: () => void
  /** The type the module knows the function in a slot by, if it knows it. */
  readonly typeOf: (slot: number) => FunctionType | undefined
}

const armed = new WeakMap<WebAssembly.Table, Armed[]>()
const told = new Set<string>()
/** What brings this thread's table level with the other threads', by the table. */
const levels = new WeakMap<WebAssembly.Table, () => void>()

export function levelledBy (table: WebAssembly.Table | undefined, level: () => void): void {
  if (table !== undefined) levels.set(table, level)
}

function once (line: string): void {
  if (told.has(line)) return
  told.add(line)
  console.warn(`orivon WASIX host: ${line}`)
}

const vectors = (type: FunctionType): boolean => type.parameters.includes('v128') || type.results.includes('v128')
const NUMBERS = new Set(['i32', 'i64', 'f32', 'f64'])
const convertible = (has: FunctionType, wants: FunctionType): boolean => !(mismatched(has, wants) && (vectors(has) || vectors(wants))) &&
  [...has.parameters, ...wants.parameters, ...has.results, ...wants.results].every((kind) => kind === 'v128' || NUMBERS.has(kind)) && has.results.length < 2 && wants.results.length < 2
const spelled = (type: FunctionType): string => `(${type.parameters.join(', ')}) -> ${type.results[0] ?? 'void'}`

/** A function that calls `callee`, which has the type `has`, as `wants`; undefined where a value has no form in the other. */
export function convertedCall (wasm: typeof WebAssembly, callee: Function, has: FunctionType, wants: FunctionType): Function | undefined {
  if (!convertible(has, wants)) return undefined
  const module = new wasm.Module(adapterModule(wants, has) as Uint8Array<ArrayBuffer>)
  return new wasm.Instance(module, { env: { f: callee as () => void } }).exports['a'] as Function
}

/** What `resolve` of one module instance answers: a slot of its `adapters` whose function makes the call, or -1. */
function resolver (wasm: typeof WebAssembly, table: WebAssembly.Table, adapters: WebAssembly.Table, lines: () => Lines): (slot: number, wanted: number) => number {
  const made = new WeakMap<object, Map<number, number>>()
  const holds = (slot: number): object | null => slot >>> 0 >= table.length ? null : table.get(slot >>> 0) as object | null
  return (slot, wanted) => {
    const callee = holds(slot)
    // The call looks at the slot again once this thread has done what the others did.
    if (callee === null) { levels.get(table)?.(); return -1 }
    let kept = made.get(callee)
    if (kept === undefined) made.set(callee, kept = new Map())
    const found = kept.get(wanted)
    if (found !== undefined) return found
    const wants = lines().types[wanted] as FunctionType
    let has: FunctionType | undefined
    // The module that holds the function may be another one: each is asked.
    for (const each of armed.get(table) ?? []) if ((has = each.typeOf(slot)) !== undefined) break
    let answer = -1
    if (has === undefined) once(`a function of a type no module of the program names was called as ${spelled(wants)}`)
    else {
      const adapter = convertedCall(wasm, callee as Function, has, wants)
      if (adapter === undefined) once(`a function of type ${spelled(has)} was called as ${spelled(wants)}: a v128 is not converted`)
      else {
        answer = adapters.grow(1)
        adapters.set(answer, adapter as unknown as null)
        if (worthSaying(has, wants)) once(castLine(has, wants))
      }
    }
    kept.set(wanted, answer)
    return answer
  }
}

/** Call once for each instance of a module that may have been rewritten; `table` is the one it calls through. */
export function armCasts (wasm: typeof WebAssembly, module: WebAssembly.Module, instance: WebAssembly.Instance, table: WebAssembly.Table | undefined): void {
  const hooks = instance.exports[CASTS_HOOK] as WebAssembly.Table | undefined
  if (hooks === undefined) return
  // Read when a call is first converted or looked at: a large program's list takes a thread longer than the rest of its start.
  let read: Lines | undefined
  const lines = (): Lines => read ??= JSON.parse(new TextDecoder().decode(wasm.Module.customSections(module, CASTS_LINES)[0])) as Lines
  if (table !== undefined) {
    const forget = instance.exports[CASTS_FORGET] as () => void
    // A program an earlier version made ready ahead has one hook, and says no slot's type.
    const typeOfSlot = instance.exports[CASTS_TYPE_OF] as ((slot: number) => number) | undefined
    const all = armed.get(table) ?? []
    all.push({ instance, forget, typeOf: (slot) => typeOfSlot === undefined ? undefined : lines().typed?.[typeOfSlot(slot)] })
    armed.set(table, all)
  }
  if (table !== undefined && hooks.length > 1) {
    const resolve = resolver(wasm, table, instance.exports[CASTS_ADAPTERS] as WebAssembly.Table, lines)
    hooks.set(1, new wasm.Instance(new wasm.Module(RESOLVE), { env: { f: resolve } }).exports['f'] as unknown as null)
  }
  const say = (at: number): void => {
    const { types, pairs } = lines()
    once(castLine(types[pairs[2 * at] as number] as FunctionType, types[pairs[2 * at + 1] as number] as FunctionType))
  }
  hooks.set(0, new wasm.Instance(new wasm.Module(SAY), { env: { f: say } }).exports['f'] as unknown as null)
}

/** For a library that goes: the slots it had may get functions of other types. */
export function disarmCasts (instance: WebAssembly.Instance, table: WebAssembly.Table): void {
  const all = armed.get(table)
  const at = all?.findIndex((each) => each.instance === instance) ?? -1
  if (at >= 0) all?.splice(at, 1)
  forgetCasts(table)
}

export function forgetCasts (table: WebAssembly.Table): void {
  for (const each of armed.get(table) ?? []) each.forget()
}
