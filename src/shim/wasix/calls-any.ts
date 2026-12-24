// Whether a module's own code calls one of some functions directly: how a program linked to load libraries, which holds
// the whole C library and so exports everything it has, says what it uses.

import { Reader } from './module-info.js'
import { blockType, importedFunctions, instruction, SECTION, sections } from './wasm-code.js'

const CALL = 0x10
const TAIL_CALL = 0x12

/** Whether any function calls one of `targets`; the bodies of those in `within` are not looked into. */
export function callsAny (bytes: Uint8Array, targets: ReadonlySet<number>, within: ReadonlySet<number> = new Set()): boolean {
  if (targets.size === 0) return false
  const found = sections(bytes)
  const code = found.find((entry) => entry.id === SECTION.CODE)
  if (code === undefined) return false
  let index = importedFunctions(bytes, found.find((entry) => entry.id === SECTION.IMPORT))
  const reader = new Reader(bytes, code.body, code.end)
  for (let left = reader.unsigned(); left > 0; left--, index++) {
    const size = reader.unsigned()
    const end = reader.at + size
    const body = new Reader(bytes, reader.at, end)
    reader.at = end
    if (within.has(index)) continue
    for (let groups = body.unsigned(); groups > 0; groups--) { body.unsigned(); blockType(body) }
    while (body.at < end) {
      const op = bytes[body.at] as number
      if (op === CALL || op === TAIL_CALL) {
        body.at++
        if (targets.has(body.unsigned())) return true
      } else instruction(body)
    }
  }
  return false
}
