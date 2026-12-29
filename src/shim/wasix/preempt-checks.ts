// A thread that only computes makes no call, so no signal reaches it: the engine cannot interrupt wasm. In a program
// that asks for it (asksForPreemption) or arms a timer (preempt-marked.ts), a module built with a library that has `__orivon_preempt` is rewritten to look at one word of the thread's own at the head of each
// loop (but for those that only count, counted-loops.ts), and at the entry of functions that recurse with none. The kernel sets the word when it posts a signal; the
// program then takes it there, as it does after a call. A module without the library's export is left as it came.

import { withoutPlaces } from './code-metadata.js'
import { Loops } from './counted-loops.js'
import { Reader } from './module-info.js'
import { blockType, extended, I32, importedFunctions, instruction, joined, leb, SECTION, type Section, sections, Unknown } from './wasm-code.js'

export const PREEMPT_ENV = 'ORIVON_PREEMPT'
/** The library's function that takes what is pending, unless the thread is inside a lock of the library's own. */
const POINT = '__orivon_preempt'
/** What the compiler calls in each block of a function that holds a `setjmp`: such a function asks for itself. */
const OWN_POINT = '__orivon_jump_point'
/** The global the rewritten module exports: where the thread's word lies, set by the guest. */
export const WORD_AT = '__orivon_preempt_at'
const GLOBAL = 6

const OP = { IF: 0x04, END: 0x0b, BR: 0x0c, BR_IF: 0x0d, BR_TABLE: 0x0e, CALL: 0x10, RETURN_CALL: 0x12, LOCAL_GET: 0x20, LOCAL_SET: 0x21, LOCAL_TEE: 0x22, GET: 0x23, LOAD: 0x28, LAST_STORE: 0x3e, CONST: 0x41, EQZ: 0x45 } as const
const VOID = 0x40
/** The bit of a memory argument's alignment that says the memory's number follows. */
const MEMORY_NAMED = 0x40

/**
 * Whether a family's programs get the checks, from how its first one is started: all of them in a terminal, where ^C
 * must end a program that only computes. Elsewhere undefined: each program that links a timer does (preempt-marked.ts).
 * `ORIVON_PREEMPT=1` or `=0` in its environment (the last) decides for every program instead.
 */
export function asksForPreemption (env: readonly string[], terminal: boolean): boolean | undefined {
  const said = env.findLast((entry) => entry === `${PREEMPT_ENV}=1` || entry === `${PREEMPT_ENV}=0`)
  return said === undefined ? (terminal ? true : undefined) : said.endsWith('1')
}

interface Body {
  readonly start: number
  readonly end: number
  readonly sizeAt: number
  /** Where the code begins, after the locals. */
  readonly code: number
  /** Where each loop's own code begins. */
  readonly loops: number[]
  readonly calls: number[]
}

interface Exported { readonly functions: Map<string, number> }

function exportsOf (bytes: Uint8Array, found: Section): Exported {
  const reader = new Reader(bytes, found.body, found.end)
  const functions = new Map<string, number>()
  for (let left = reader.unsigned(); left > 0; left--) {
    const name = reader.name()
    const kind = reader.byte()
    const index = reader.unsigned()
    if (kind === 0) functions.set(name, index)
  }
  return { functions }
}

/** The LEB128 number at `at`, as `Reader.unsigned` reads it. */
function unsignedAt (bytes: Uint8Array, at: number): number {
  let value = bytes[at] as number
  if (value < 0x80) return value
  value &= 0x7f
  for (let shift = 7; shift < 35; shift += 7) {
    const byte = bytes[++at] as number
    value += (byte & 0x7f) * 2 ** shift
    if (byte < 0x80) break
  }
  return value
}

function scan (bytes: Uint8Array, code: Section): Body[] {
  const reader = new Reader(bytes, code.body, code.end)
  const bodies: Body[] = []
  for (let left = reader.unsigned(); left > 0; left--) {
    const sizeAt = reader.at
    const size = reader.unsigned()
    const start = reader.at
    const body = new Reader(bytes, start, start + size)
    for (let groups = body.unsigned(); groups > 0; groups--) { body.unsigned(); blockType(body) }
    const found: Body = { sizeAt, start, end: start + size, code: body.at, loops: [], calls: [] }
    const loops = new Loops()
    while (body.at < body.end) {
      const at = body.at
      const op = bytes[at] as number
      if (op === OP.CALL || op === OP.RETURN_CALL) {
        body.at++
        const callee = body.unsigned()
        found.calls.push(callee)
        loops.step(OP.CALL, callee, body.at, undefined)
        continue
      }
      if (op === OP.BR || op === OP.BR_IF || op === OP.BR_TABLE) {
        body.at++
        const count = op === OP.BR_TABLE ? body.unsigned() + 1 : 1
        const targets = Array.from({ length: count }, () => body.unsigned())
        loops.step(op, targets[0] as number, body.at, targets)
        continue
      }
      // A load or a store is skipped here: what `instruction` says of one costs more than the whole scan.
      if (op >= OP.LOAD && op <= OP.LAST_STORE) {
        body.at++
        if ((body.unsigned() & MEMORY_NAMED) !== 0) body.unsigned()
        body.skipLeb()
        loops.step(op, 0, body.at, undefined)
        continue
      }
      let value = 0
      // The local or the constant, read where it lies: a Reader for each would cost more than the whole scan.
      if (op === OP.LOCAL_GET || op === OP.LOCAL_SET || op === OP.LOCAL_TEE || op === OP.CONST) value = unsignedAt(bytes, at + 1)
      instruction(body)
      loops.step(op, value, body.at, undefined)
    }
    found.loops.push(...loops.sorted())
    bodies.push(found)
    reader.at = start + size
  }
  return bodies
}

/** The defined functions that may call themselves through direct calls: those of a cycle of the call graph. */
function recursive (bodies: readonly Body[], imported: number): Set<number> {
  const found = new Set<number>()
  const order = new Int32Array(bodies.length).fill(-1)
  const low = new Int32Array(bodies.length)
  const held: number[] = []
  const holding = new Uint8Array(bodies.length)
  let next = 0
  for (let root = 0; root < bodies.length; root++) {
    if (order[root] !== -1) continue
    const stack: Array<[number, number]> = [[root, 0]]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as [number, number]
      const [at, call] = frame
      if (call === 0 && order[at] === -1) {
        order[at] = low[at] = next++
        held.push(at)
        holding[at] = 1
      }
      const calls = (bodies[at] as Body).calls
      if (call < calls.length) {
        frame[1]++
        const to = (calls[call] as number) - imported
        if (to < 0) continue
        if (to === at) found.add(at)
        if (order[to] === -1) stack.push([to, 0])
        else if (holding[to] === 1) low[at] = Math.min(low[at] as number, order[to] as number)
        continue
      }
      stack.pop()
      const parent = stack[stack.length - 1]
      if (parent !== undefined) low[parent[0]] = Math.min(low[parent[0]] as number, low[at] as number)
      if (low[at] !== order[at]) continue
      const members = held.splice(held.lastIndexOf(at))
      for (const member of members) {
        holding[member] = 0
        if (members.length > 1) found.add(member)
      }
    }
  }
  return found
}

/** The global asyncify keeps its state in, read from its own getter; undefined in a module built without it. */
function asyncifyState (bytes: Uint8Array, bodies: readonly Body[], index: number | undefined, imported: number): number | undefined {
  if (index === undefined) return undefined
  const body = bodies[index - imported]
  if (body === undefined || bytes[body.code] !== OP.GET) throw new Unknown()
  return new Reader(bytes, body.code + 1, body.end).unsigned()
}

/** The question a thread asks: its word, and when that is set, the library's point; never while a stack moves. */
function question (word: number, point: number, state: number | undefined): number[] {
  const taken = [OP.CALL, ...leb(point)]
  const guarded = state === undefined ? taken : [OP.GET, ...leb(state), OP.EQZ, OP.IF, VOID, ...taken, OP.END]
  return [OP.GET, ...leb(word), OP.LOAD, 2, 0, OP.IF, VOID, ...guarded, OP.END]
}

function rewrite (bytes: Uint8Array): Uint8Array {
  const all = withoutPlaces(bytes, sections(bytes))
  const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
  const [globals, exports, code] = [find(GLOBAL), find(SECTION.EXPORT), find(SECTION.CODE)]
  if (exports === undefined) return bytes
  const { functions } = exportsOf(bytes, exports)
  const point = functions.get(POINT)
  if (point === undefined || globals === undefined || code === undefined) return bytes

  const imports = find(SECTION.IMPORT)
  const imported = importedFunctions(bytes, imports)
  const bodies = scan(bytes, code)
  const state = asyncifyState(bytes, bodies, functions.get('asyncify_get_state'), imported)
  // What the point itself calls must not ask again.
  const left = new Set([point, ...[...functions].filter(([name]) => name.startsWith('asyncify_')).map(([, index]) => index)])
  // A handler may leave such a function's loop by a jump back into the function itself, which only a call the compiler knew of can.
  const own = functions.get(OWN_POINT)
  if (own !== undefined) bodies.forEach((body, index) => { if (index + imported === own || body.calls.includes(own)) left.add(index + imported) })
  const word = importedGlobals(bytes, imports) + new Reader(bytes, globals.body, globals.end).unsigned()
  const ask = question(word, point, state)
  const cycles = recursive(bodies, imported)

  const hints: Array<readonly number[]> = []
  const rewritten = bodies.map((body, index) => {
    const places = body.loops.length === 0 && cycles.has(index) ? [body.code] : body.loops
    if (places.length === 0 || left.has(index + imported)) return bytes.subarray(body.sizeAt, body.end)
    const parts: Array<Uint8Array | number[]> = []
    const offsets: number[] = []
    let copied = body.start
    let added = 0
    for (const at of places) {
      parts.push(bytes.subarray(copied, at), ask)
      offsets.push(at - body.start + added + ask.indexOf(OP.IF, 1 + leb(word).length))
      added += ask.length
      copied = at
    }
    hints.push([...leb(index + imported), ...leb(offsets.length), ...offsets.flatMap((offset) => [...leb(offset), 1, 0])])
    parts.push(bytes.subarray(copied, body.end))
    const changed = joined(parts)
    return joined([leb(changed.length), changed])
  })
  const codeBody = joined([leb(rewritten.length), ...rewritten])

  const name = new TextEncoder().encode(WORD_AT)
  return joined([bytes.subarray(0, 8), ...all.map((section) => {
    if (section === globals) return extended(bytes, globals, [[I32, 1, OP.CONST, 0, OP.END]])
    if (section === exports) return extended(bytes, exports, [[...leb(name.length), ...name, 3, ...leb(word)]])
    // The engine lays the branch out of line, which is most of what the check would else cost a loop.
    if (section === code) return joined([hintSection(hints), [SECTION.CODE, ...leb(codeBody.length)], codeBody])
    return bytes.subarray(section.start, section.end)
  })])
}

/** The `metadata.code.branch_hint` section: for each function, where its branches that are rarely taken begin. */
function hintSection (hints: ReadonlyArray<readonly number[]>): Uint8Array {
  const name = new TextEncoder().encode('metadata.code.branch_hint')
  const body = joined([leb(name.length), name, leb(hints.length), ...hints])
  return joined([[0, ...leb(body.length)], body])
}

function importedGlobals (bytes: Uint8Array, found: Section | undefined): number {
  if (found === undefined) return 0
  const reader = new Reader(bytes, found.body, found.end)
  let globals = 0
  for (let left = reader.unsigned(); left > 0; left--) {
    reader.name()
    reader.name()
    const kind = reader.byte()
    if (kind === 0) reader.unsigned()
    else if (kind === 1) { reader.value(); reader.limits() } else if (kind === 2) reader.limits()
    else if (kind === 3) { reader.value(); reader.byte(); globals++ } else if (kind === 4) { reader.byte(); reader.unsigned() } else throw new Unknown()
  }
  return globals
}

/** `bytes` asking for signals in its loops; as they came where the library has no point or this cannot read them. */
export function addPreemptionChecks (bytes: Uint8Array): Uint8Array {
  try {
    return rewrite(bytes)
  } catch (error) {
    if (error instanceof Unknown) return bytes
    throw error
  }
}
