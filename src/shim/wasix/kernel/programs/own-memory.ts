// An ordinary `wasm32-wasip1` program defines its memory, and the kernel, which answers its calls, must see it. So its
// bytes are rewritten: the memory becomes the import `env.memory`, shared, of the size it asked for. A memory import
// takes no index from functions, tables or globals, so the code stays as it is, and the memory keeps its export.

import { type Limits, MalformedModule, MOST_ITEMS, Reader } from '../../module-info.js'

const SECTION = { CUSTOM: 0, TYPE: 1, IMPORT: 2, MEMORY: 5 } as const
const MEMORY_KIND = 2
const FLAG = { MAXIMUM: 1, SHARED: 2, MEMORY64: 4 } as const
/** The most a 32-bit memory holds, in pages of 64 KiB: a shared memory must name a maximum. */
const MOST_PAGES = 65536
const HEADER_BYTES = 8

interface Section {
  readonly id: number
  /** The whole section, its id and size included. */
  readonly start: number
  readonly end: number
  /** Where its contents begin. */
  readonly body: number
}

function sections (bytes: Uint8Array): Section[] {
  const found: Section[] = []
  const file = new Reader(bytes, HEADER_BYTES, bytes.length)
  while (file.at < file.end) {
    if (found.length >= MOST_ITEMS) throw new MalformedModule('the module has more sections than an engine takes')
    const start = file.at
    const id = file.byte()
    const size = file.unsigned()
    const body = file.at
    if (body + size > bytes.length) throw new MalformedModule('a section runs past the end of the module')
    found.push({ id, start, body, end: body + size })
    file.at = body + size
  }
  return found
}

function leb (value: number): number[] {
  const out: number[] = []
  do {
    const byte = value % 128
    value = Math.floor(value / 128)
    out.push(value > 0 ? byte | 0x80 : byte)
  } while (value > 0)
  return out
}

function joined (parts: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Refuses what a kernel's memory cannot be, and answers the limits to import. */
function sharedLimits (flags: number, limits: Limits): number[] {
  if ((flags & FLAG.MEMORY64) !== 0) throw new MalformedModule('the program uses a 64-bit memory, which this host does not run')
  return [FLAG.MAXIMUM | FLAG.SHARED, ...leb(limits.minimum), ...leb(limits.maximum ?? MOST_PAGES)]
}

function readLimits (reader: Reader): { readonly flags: number, readonly limits: Limits } {
  const flags = reader.bytes[reader.at] as number
  return { flags, limits: reader.limits() }
}

function section (id: number, body: Uint8Array): Uint8Array {
  return joined([[id, ...leb(body.length)], body])
}

interface Imports {
  /** The entries, each as written, the memory's (when there is one) made shared. */
  readonly entries: Array<Uint8Array | readonly number[]>
  readonly memories: number
  /** A memory import that was not shared. */
  readonly changed: boolean
}

function readImports (bytes: Uint8Array, found: Section | undefined): Imports {
  const entries: Array<Uint8Array | readonly number[]> = []
  let memories = 0
  let changed = false
  if (found === undefined) return { entries, memories, changed }
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  if (count > MOST_ITEMS) throw new MalformedModule('the module has more imports than an engine takes')
  for (let index = 0; index < count; index++) {
    const start = reader.at
    reader.name()
    reader.name()
    const kind = reader.byte()
    if (kind === MEMORY_KIND) {
      memories++
      const limitsAt = reader.at
      const { flags, limits } = readLimits(reader)
      if ((flags & FLAG.SHARED) === 0 || (flags & FLAG.MEMORY64) !== 0) {
        entries.push(joined([bytes.subarray(start, limitsAt), sharedLimits(flags, limits)]))
        changed = true
        continue
      }
    } else if (kind === 0) reader.unsigned()
    else if (kind === 1) { reader.value(); reader.limits() } else if (kind === 3) { reader.value(); reader.byte() } else if (kind === 4) { reader.byte(); reader.unsigned() } else {
      throw new MalformedModule('an import is of no kind this host knows')
    }
    entries.push(bytes.subarray(start, reader.at))
  }
  return { entries, memories, changed }
}

/** The bytes to compile: the same ones for a program that already imports a shared memory, or has none. */
export function importOwnMemory (bytes: Uint8Array): Uint8Array {
  const all = sections(bytes)
  const importSection = all.find((entry) => entry.id === SECTION.IMPORT)
  const memorySection = all.find((entry) => entry.id === SECTION.MEMORY)
  const imports = readImports(bytes, importSection)

  let own: number[] | undefined
  if (memorySection !== undefined) {
    const reader = new Reader(bytes, memorySection.body, memorySection.end)
    const count = reader.unsigned()
    if (count + imports.memories > 1) throw new MalformedModule('the program has more than one memory, which this host does not run')
    if (count === 1) {
      const { flags, limits } = readLimits(reader)
      own = sharedLimits(flags, limits)
    }
  }
  if (imports.memories > 1) throw new MalformedModule('the program has more than one memory, which this host does not run')
  if (own === undefined && !imports.changed) return bytes

  const entries = [...imports.entries]
  if (own !== undefined) {
    const name = (text: string): number[] => [text.length, ...new TextEncoder().encode(text)]
    entries.push([...name('env'), ...name('memory'), MEMORY_KIND, ...own])
  }
  const rewritten = section(SECTION.IMPORT, joined([leb(entries.length), ...entries]))

  const parts: Uint8Array[] = [bytes.subarray(0, HEADER_BYTES)]
  // Where there is no import section it goes before the first section that must follow it.
  let placed = importSection !== undefined
  for (const entry of all) {
    if (!placed && entry.id !== SECTION.CUSTOM && entry.id !== SECTION.TYPE) {
      parts.push(rewritten)
      placed = true
    }
    if (entry === importSection) parts.push(rewritten)
    else if (entry !== memorySection) parts.push(bytes.subarray(entry.start, entry.end))
  }
  if (!placed) parts.push(rewritten)
  return joined(parts)
}
