// Whether a program has code that acts on every exception that passes, a `catch_all`. A context of one that has none is dropped with an
// exception of the host's own, which only the host's loop takes and goes on from (guest/local/kept-stacks.ts); of one that has, or that has
// loaded or made more code since, with a trap, which nothing can go on from. A `catch_all` that only throws on is none: the
// compiler puts one in each function that calls `setjmp`.

import type { ModuleInfo } from './module-info.js'
import { Reader } from './module-info.js'
import { blockType, instruction, pastPlain, SECTION, sections } from './wasm-code.js'

const [BLOCK, LOOP, IF, TRY, RETHROW, THROW_REF, END, CATCH_ALL, TRY_TABLE, LOCAL_GET, LOCAL_SET, LOCAL_TEE] = [0x02, 0x03, 0x04, 0x06, 0x09, 0x0a, 0x0b, 0x19, 0x1f, 0x20, 0x21, 0x22]
/** Of a `try_table`: 0 and 1 name a tag, 2 and 3 none. */
const FIRST_CATCH_ALL_KIND = 2

/** The labels a `try_table` sends whatever passes to; reads past its head. */
function catchAllLabels (body: Reader): number[] {
  const labels: number[] = []
  body.at++
  blockType(body)
  for (let left = body.unsigned(); left > 0; left--) {
    const kind = body.byte()
    if (kind < FIRST_CATCH_ALL_KIND) body.unsigned()
    const label = body.unsigned()
    if (kind >= FIRST_CATCH_ALL_KIND) labels.push(label)
  }
  return labels
}

function hasCatchAll (body: Reader): boolean {
  while (body.at < body.end) {
    const at = body.at = pastPlain(body.bytes, body.at, body.end)
    if (at >= body.end) return false
    if (body.bytes[at] === CATCH_ALL) return true
    if (body.bytes[at] === TRY_TABLE) { if (catchAllLabels(body).length > 0) return true } else instruction(body)
  }
  return false
}

/** Whether what comes next throws on, at once or by way of locals. A global is another matter: the next context may run on that stack pointer. */
function throwsOn ({ bytes, at, end }: Reader): boolean {
  const ahead = new Reader(bytes, at, end)
  for (;;) {
    const op = ahead.byte()
    if (op === THROW_REF) return true
    if (op !== LOCAL_GET && op !== LOCAL_SET && op !== LOCAL_TEE) return false
    ahead.unsigned()
  }
}

/** Whether one of them does more than throw on what it took. */
function actsOnAll (body: Reader): boolean {
  const { bytes } = body
  /** For each open block, whether a `catch_all` leads to its end; a loop's label is its start. */
  const open: Array<{ readonly loops: boolean, taken: boolean }> = [{ loops: false, taken: false }]
  while (body.at < body.end) {
    const op = bytes[body.at]
    if (op === TRY_TABLE) {
      for (const label of catchAllLabels(body)) {
        const target = open[open.length - 1 - label]
        if (target === undefined || target.loops) return true
        target.taken = true
      }
      open.push({ loops: false, taken: false })
      continue
    }
    if (op === CATCH_ALL && bytes[body.at + 1] !== RETHROW) return true
    if (op === END) {
      body.at++
      if (open.pop()?.taken === true && !throwsOn(body)) return true
      continue
    }
    if (op === BLOCK || op === LOOP || op === IF || op === TRY) open.push({ loops: op === LOOP, taken: false })
    instruction(body)
  }
  return false
}

export function catchesAll (bytes: Uint8Array, info: ModuleInfo): boolean {
  // Only a program with contexts is asked, since every function has to be read.
  if (!info.imports.some((entry) => entry.name === 'context_create')) return true
  try {
    const code = sections(bytes).find((entry) => entry.id === SECTION.CODE)
    if (code === undefined) return false
    const reader = new Reader(bytes, code.body, code.end)
    const count = reader.unsigned()
    for (let index = 0; index < count; index++) {
      const size = reader.unsigned()
      const body = new Reader(bytes, reader.at, reader.at + size)
      reader.at = body.end
      const locals = body.unsigned()
      for (let local = 0; local < locals; local++) { body.unsigned(); blockType(body) }
      const first = body.at
      if (!hasCatchAll(body)) continue
      body.at = first
      if (actsOnAll(body)) return true
    }
    return false
  } catch {
    // An instruction this reader does not know.
    return true
  }
}
