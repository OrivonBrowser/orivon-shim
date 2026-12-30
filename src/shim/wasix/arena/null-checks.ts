// A program started with NULL_CHECKS_ENV in its environment has each load and store ask first whether it is near
// address 0, where wasm has memory and Linux has none. The handler then runs inside the frame that faulted, so it may
// leave by siglongjmp, which a handler of an engine's trap cannot. Libraries loaded later are not checked.

import { withoutPlaces } from '../code-metadata.js'
import { Reader } from '../module-info.js'
import { blockType, constant, extended, FUNC_TYPE, I32, importedFunctions, instruction, joined, leb, type MemoryInstruction, SECTION, type Section, sections, typeCount, Unknown } from '../wasm-code.js'
import { parameterCounts, Scratch } from './rewrite.js'

export const NULL_CHECKS_ENV = 'ORIVON_NULL_CHECKS'
/** Where wasm-ld starts a program's own data. */
const GUARDED = 1024
/** The library's export that runs the handler (sigaction.c). A program without it just faults. */
const FAULT = '__orivon_fault'

const OP = { UNREACHABLE: 0x00, IF: 0x04, END: 0x0b, CALL: 0x10, DROP: 0x1a, GET: 0x20, SET: 0x21, TEE: 0x22, LOAD: 0x28, CONST: 0x41, LT_U: 0x49 } as const
const VOID = 0x40

/** Whether a family's first program, started with this environment, asks for it. */
export const asksForNullChecks = (env: readonly string[]): boolean => env.includes(`${NULL_CHECKS_ENV}=1`)

function exported (bytes: Uint8Array, found: Section | undefined, wanted: string): number | undefined {
  if (found === undefined) return undefined
  const reader = new Reader(bytes, found.body, found.end)
  for (let left = reader.unsigned(); left > 0; left--) {
    const name = reader.name()
    const kind = reader.byte()
    const index = reader.unsigned()
    if (kind === 0 && name === wanted) return index
  }
  return undefined
}

/** The handler, then a load no memory holds: the engine's words for it are SIGSEGV's. */
function faulting (fault: number | undefined): number[] {
  const handled = fault === undefined ? [] : [OP.CALL, ...leb(fault)]
  return [0, ...handled, OP.CONST, ...constant(-4), OP.LOAD, 2, ...leb(0xfffffff0), OP.DROP, OP.UNREACHABLE, OP.END]
}

/** The instruction with the question before it. Its operands but the address go to locals and come back. */
function checked (found: MemoryInstruction & { kind: 'load' | 'store' | 'atomic' }, original: Uint8Array, scratch: Scratch, fault: number): number[] {
  const [address, ...rest] = scratch.take([I32, ...found.params.slice(1)]) as [number, ...number[]]
  return [
    ...rest.slice().reverse().flatMap((local) => [OP.SET, ...leb(local)]),
    OP.TEE, ...leb(address),
    OP.GET, ...leb(address), OP.CONST, ...constant(GUARDED - found.offset), OP.LT_U,
    OP.IF, VOID, OP.CALL, ...leb(fault), OP.END,
    ...rest.flatMap((local) => [OP.GET, ...leb(local)]),
    ...original
  ]
}

function rewritten (bytes: Uint8Array, start: number, end: number, params: number, fault: number): Uint8Array | undefined {
  const body = new Reader(bytes, start, end)
  const groups = body.unsigned()
  const groupsAt = body.at
  let declared = 0
  for (let group = 0; group < groups; group++) { declared += body.unsigned(); blockType(body) }
  const codeAt = body.at
  const scratch = new Scratch(params + declared)
  const parts: Array<Uint8Array | number[]> = []
  let copied = codeAt
  while (body.at < end) {
    const at = body.at
    const found = instruction(body)
    if (found === undefined || found.kind === 'bulk' || found.offset >= GUARDED) continue
    parts.push(bytes.subarray(copied, at), checked(found, bytes.subarray(at, body.at), scratch, fault))
    copied = body.at
  }
  if (parts.length === 0) return undefined
  const locals = joined([leb(groups + scratch.types.length), bytes.subarray(groupsAt, codeAt), ...scratch.types.map((type) => [1, type])])
  const changed = joined([locals, ...parts, bytes.subarray(copied, end)])
  return joined([leb(changed.length), changed])
}

function rewrite (bytes: Uint8Array): Uint8Array {
  const all = withoutPlaces(bytes, sections(bytes))
  const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
  const types = find(SECTION.TYPE)
  const functions = find(SECTION.FUNCTION)
  const code = find(SECTION.CODE)
  if (types === undefined || functions === undefined || code === undefined) throw new Unknown()

  const signature = typeCount(bytes, types)
  const counts = parameterCounts(bytes, types, functions)
  const reader = new Reader(bytes, code.body, code.end)
  const count = reader.unsigned()
  const helper = importedFunctions(bytes, find(SECTION.IMPORT)) + count
  const bodies: Uint8Array[] = []
  for (let index = 0; index < count; index++) {
    const sizeAt = reader.at
    const size = reader.unsigned()
    const start = reader.at
    reader.at = start + size
    bodies.push(rewritten(bytes, start, start + size, counts[index] as number, helper) ?? bytes.subarray(sizeAt, start + size))
  }
  const body = faulting(exported(bytes, find(SECTION.EXPORT), FAULT))
  const codeBody = joined([leb(count + 1), ...bodies, joined([leb(body.length), body])])
  return joined([bytes.subarray(0, 8), ...all.map((section) => {
    if (section === types) return extended(bytes, types, [[FUNC_TYPE, 0, 0]])
    if (section === functions) return extended(bytes, functions, [leb(signature)])
    if (section === code) return joined([[SECTION.CODE, ...leb(codeBody.length)], codeBody])
    return bytes.subarray(section.start, section.end)
  })])
}

/** `bytes` with its accesses checked; as they came where this cannot read them. */
export function addNullChecks (bytes: Uint8Array): Uint8Array {
  try {
    return rewrite(bytes)
  } catch (error) {
    if (error instanceof Unknown) return bytes
    throw error
  }
}
