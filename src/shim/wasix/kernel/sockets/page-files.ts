// The files that travel with a page server's bytes: what the program passes becomes what the server is told of and
// holds until it releases it, and what the server sends becomes an open file of the family.

import { budgetOf } from '../budget.js'
import { holdFile } from '../descriptors.js'
import type { Kernel, OpenFile } from '../types.js'
import { bytesOfFile, type Holder, viewsOf, watchFile } from '../shared/own-memory.js'
import { sealedMemoryFile } from '../vfs/anonymous.js'
import { vfsFor } from '../vfs/index.js'
import { MemoryFile } from '../vfs/memory.js'
import { Conduit } from '../waiting/conduit.js'
import { STALL_MS } from '../../../wasi-p2/release.js'
import { PipeEnd, pipeEnd } from '../waiting/pipe.js'
import { lastBytes } from './carry.js'
import { familyNet } from './family.js'
import { pipeFromPort, pipeToPort, type Queued } from './page-pipes.js'
import type { FromHost, MemoryView, PassedFile, SentFile } from './page-protocol.js'

/** A file the server holds: `release` gives it back. */
export interface Lent {
  release (): void
  /** For a memory file alone. */
  read?: (offset: number, length: number) => Uint8Array<ArrayBuffer>
}

const numbers = new WeakMap<Kernel, number>()
const queues = new WeakMap<Kernel, Queued>()
const memories = new WeakMap<WebAssembly.Memory, number>()
let made = 0

function nextFile (kernel: Kernel): number {
  const next = (numbers.get(kernel) ?? 0) + 1
  numbers.set(kernel, next)
  return next
}

const queuedOf = (kernel: Kernel): Queued => {
  let queued = queues.get(kernel)
  if (queued === undefined) queues.set(kernel, queued = { bytes: 0 })
  return queued
}

const memoryNumber = (memory: WebAssembly.Memory): number => {
  let number = memories.get(memory)
  if (number === undefined) memories.set(memory, number = ++made)
  return number
}

const viewsKey = (views: readonly MemoryView[]): string => views.map((view) => `${memoryNumber(view.memory)}:${view.address}:${view.offset}:${view.length}`).join(' ')

const give = (done: () => void | Promise<void>): void => {
  const released = done()
  if (released !== undefined) released.catch((error: unknown) => { console.error('orivon WASIX host: a file the page held was not released', error) })
}

/** `pipeToPort`, and the family's end waits for what a program wrote and closed, while the server goes on taking it. */
function pipeOut (kernel: Kernel, conduit: Conduit, port: MessagePort, done: () => void): () => void {
  let gone = (): void => {}
  const carried = new Promise<void>((resolve) => { gone = resolve })
  const unwatch = conduit.onChange(() => {
    if (!conduit.ended) return
    unwatch()
    familyNet(kernel).linger(lastBytes(carried, conduit, STALL_MS))
  })
  return pipeToPort(conduit, port, () => { unwatch(); gone(); done() })
}

/** Files that came for a program that is gone: whoever is at the other end of a pipe is told that nobody has this one. */
export function refuseFiles (kernel: Kernel, files: readonly SentFile[]): void {
  for (const sent of files) {
    const file = sent?.kind === 'pipe' ? takeFile(kernel, sent) : undefined
    if (file !== undefined) give(holdFile(file))
  }
}

export interface Passing { readonly passed: PassedFile, readonly lent: Lent | undefined, readonly transfer: MessagePort | undefined }

/** `file` as the server is told of it, held for the server while `lent` is not released. */
export function passFile (kernel: Kernel, file: OpenFile, post: (message: FromHost) => void, holder: Holder): Passing {
  const id = nextFile(kernel)
  if (file instanceof MemoryFile) {
    const done = holdFile(file)
    const { node } = file
    node.own?.offer()
    let size = node.size
    let views = viewsOf(kernel, node)
    let key = viewsKey(views)
    const stop = watchFile(kernel, node, () => {
      if (node.size !== size) post({ type: 'resized', file: id, size: size = node.size })
      const now = viewsOf(kernel, node)
      const nowKey = viewsKey(now)
      if (nowKey !== key) {
        key = nowKey
        post({ type: 'mapped', file: id, views: views = now })
      }
    }, holder)
    const lent: Lent = { release: () => { stop(); give(done) }, read: (offset, length) => bytesOfFile(kernel, node, offset, length) }
    return { passed: { file: id, kind: 'memory', size, views }, lent, transfer: undefined }
  }
  if (file instanceof PipeEnd) {
    const done = holdFile(file)
    const { port1, port2 } = new MessageChannel()
    const writes = file.end === 'write'
    const stop = writes ? pipeFromPort(port1, file.pipe, () => { give(done) }, queuedOf(kernel)) : pipeOut(kernel, file.pipe, port1, () => { give(done) })
    return { passed: { file: id, kind: 'pipe', end: file.end, port: port2 }, lent: { release: stop }, transfer: port2 }
  }
  return { passed: { file: id, kind: 'other' }, lent: undefined, transfer: undefined }
}

/** The open file a `SentFile` becomes; undefined for one that says nothing sensible. */
export function takeFile (kernel: Kernel, sent: SentFile): OpenFile | undefined {
  const { kind } = sent ?? {}
  if (sent.kind === 'memory' && sent.bytes instanceof Uint8Array) return sealedMemoryFile(vfsFor(kernel), sent.bytes)
  if (sent.kind === 'pipe' && sent.port instanceof MessagePort && (sent.end === 'read' || sent.end === 'write')) {
    const conduit = new Conduit(false, budgetOf(kernel))
    if (sent.end === 'read') pipeFromPort(sent.port, conduit, () => { conduit.end() }, queuedOf(kernel))
    else pipeOut(kernel, conduit, sent.port, () => { conduit.breakOff() })
    return pipeEnd(conduit, sent.end)
  }
  console.warn(`orivon WASIX host: the page's server sent a file of no known kind (${String(kind)})`)
  return undefined
}
