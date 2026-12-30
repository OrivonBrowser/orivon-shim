// The files of a site that a program sees from the start and that are fetched when it first opens or reads them. Each is
// checked by its SHA-256, a file in pieces piece by piece, before a byte of it is given. A file in a pack is checked with
// the pack, which is fetched once for all its files. The names are made of the sums,
// so the browser's HTTP cache answers a second visit with no request. Bytes of files that no program has open are
// dropped past `KEPT_BYTES`: they are read again from that cache.

import { digestOf } from '../wasix/kernel/programs/prepare.js'
import type { LaterFile } from './protocol.js'
import { ungzipped } from './gzip-copy.js'

/** The bytes held of files fetched, beyond the one being read. */
export const KEPT_BYTES = 64 * 1024 * 1024
/** Twice that: what is held of files that are open before their pieces are dropped too. */
const OPEN_BYTES = 2 * KEPT_BYTES
/** How long a fetch may give nothing before it counts as failed. */
const STALL_MS = 30_000
/** How many are fetched ahead at once. */
const AHEAD_AT_ONCE = 6
/** The line a run writes for each file first opened, where the program is started with `ORIVON_FILES_LOG=1`. */
export const OPENED_LINE = 'orivon-file-opened '

interface Held {
  readonly path: string
  readonly bytes: Promise<Uint8Array>
  /** 0 until it has come. */
  size: number
}

export interface LaterOptions {
  readonly fetch?: typeof fetch
  readonly log?: boolean
  readonly kept?: number
  readonly stall?: number
}

export class LaterFiles {
  /** By `path` or `path#piece`, the one used longest ago first. */
  readonly #held = new Map<string, Held>()
  #bytes = 0
  readonly #open = new Map<string, number>()
  readonly #seen = new Set<string>()
  readonly #options: LaterOptions

  constructor (options: LaterOptions = {}) {
    this.#options = options
  }

  opened (file: LaterFile): void {
    const carrier = file.in?.pack ?? file
    this.#open.set(carrier.path, (this.#open.get(carrier.path) ?? 0) + 1)
    // Asked for at once, so that the read that follows finds it on its way; a file in pieces waits for the read to say which.
    if (carrier.pieces === undefined && file.size > 0) void this.#part(carrier, 0, false, file.path).catch(() => {})
  }

  closed (file: LaterFile): void {
    const { path } = file.in?.pack ?? file
    const left = (this.#open.get(path) ?? 1) - 1
    if (left === 0) this.#open.delete(path)
    else this.#open.set(path, left)
    this.#drop()
  }

  /** A file in a pack is answered as a view of the pack's bytes, which the reader must not write to or give away. */
  async read (file: LaterFile, position: number, length: number): Promise<Uint8Array> {
    const end = Math.min(file.size, position + length)
    if (end <= position) return new Uint8Array()
    const within = file.in
    const carrier = within?.pack ?? file
    const from = (within?.offset ?? 0) + position
    const to = from + (end - position)
    const said = within === undefined ? undefined : file.path
    const { pieces } = carrier
    if (pieces === undefined) {
      const whole = await this.#part(carrier, 0, false, said)
      return within === undefined ? whole.slice(from, to) : whole.subarray(from, to)
    }
    let out: Uint8Array | undefined
    for (let at = from; at < to;) {
      const index = Math.floor(at / pieces.size)
      const part = await this.#part(carrier, index, false, said)
      const start = at - index * pieces.size
      const take = part.subarray(start, Math.min(part.length, start + (to - at)))
      if (within !== undefined && at === from && take.length === to - from) return take
      out ??= new Uint8Array(to - from)
      out.set(take, at - from)
      at += take.length
    }
    return out as Uint8Array
  }

  /** Fetches what `list` names, in its order, a few at once, at a low priority. A file in a pack brings the pack, or the
   * pieces of it that hold the file. A failure waits for the program to ask. */
  async ahead (files: readonly LaterFile[], list: readonly string[]): Promise<void> {
    const byPath = new Map(files.map((file) => [file.path, file]))
    const wanted = new Map<string, { file: LaterFile, piece: number }>()
    for (const entry of list) {
      const hash = entry.lastIndexOf('#')
      const piece = hash > 0 && /^\d+$/.test(entry.slice(hash + 1)) ? Number(entry.slice(hash + 1)) : undefined
      const file = byPath.get(piece === undefined ? entry : entry.slice(0, hash))
      if (file === undefined || file.size === 0) continue
      const carrier = file.in?.pack ?? file
      let first = piece ?? 0
      let last = first
      const each = carrier.pieces?.size
      if (file.in !== undefined && each !== undefined) {
        first = Math.floor(file.in.offset / each)
        last = Math.floor((file.in.offset + file.size - 1) / each)
      }
      for (let at = first; at <= last && at < (carrier.pieces?.parts.length ?? 1); at++) wanted.set(`${carrier.path}#${String(at)}`, { file: carrier, piece: at })
    }
    const queue = [...wanted.values()]
    let next = 0
    const one = async (): Promise<void> => {
      while (next < queue.length) {
        const { file, piece } = queue[next++] as { file: LaterFile, piece: number }
        await this.#part(file, piece, true).catch(() => {})
      }
    }
    await Promise.all(Array.from({ length: AHEAD_AT_ONCE }, one))
  }

  /** `said` is what a log of opened files names in place of the part: the file that was asked for, where it is in a pack. */
  async #part (file: LaterFile, index: number, ahead = false, said?: string): Promise<Uint8Array> {
    const key = file.pieces === undefined ? file.path : `${file.path}#${String(index)}`
    if (!ahead) this.#say(said ?? key)
    const found = this.#held.get(key)
    if (found !== undefined) {
      this.#held.delete(key)
      this.#held.set(key, found)
      return await found.bytes
    }
    const part = file.pieces?.parts[index]
    const held: Held = { path: file.path, size: 0, bytes: this.#fetched(part?.url ?? file.url as string, part?.sha256 ?? file.sha256, ahead, file.gzip === true) }
    this.#held.set(key, held)
    try {
      const bytes = await held.bytes
      const whole = file.pieces === undefined ? file.size : Math.min(file.pieces.size, file.size - index * file.pieces.size)
      if (bytes.length !== whole) throw this.#failed(part?.url ?? file.url as string, `has ${String(bytes.length)} bytes where ${String(whole)} are listed`)
      if (this.#held.get(key) === held && held.size === 0) {
        held.size = bytes.length
        this.#bytes += held.size
        this.#drop(key)
      }
      return bytes
    } catch (error) {
      // Tried again at the next open or read.
      if (this.#held.get(key) === held) this.#held.delete(key)
      throw error
    }
  }

  #say (key: string): void {
    if (this.#options.log !== true || this.#seen.has(key)) return
    this.#seen.add(key)
    console.log(OPENED_LINE + key)
  }

  /** Never the one at `keep`, which is being read. */
  #drop (keep?: string): void {
    const most = this.#options.kept ?? KEPT_BYTES
    for (const open of [false, true]) {
      const limit = open ? Math.max(most, this.#options.kept === undefined ? OPEN_BYTES : most * 2) : most
      for (const [key, held] of this.#held) {
        if (this.#bytes <= limit) return
        if (key === keep || held.size === 0 || (!open && this.#open.has(held.path))) continue
        this.#held.delete(key)
        this.#bytes -= held.size
      }
    }
  }

  #failed (url: string, why: string): Error {
    console.warn(`orivon: ${url} ${why}`)
    return Object.assign(new Error(`${url} ${why}`), { name: 'OrivonError', code: 'unavailable' })
  }

  /** The cached answer first: its name is its sum. A wrong or refused one is asked of the server again. */
  async #fetched (url: string, sha256: string, ahead: boolean, gzip: boolean): Promise<Uint8Array> {
    let why = ''
    for (const cache of ['force-cache', 'reload'] as const) {
      const stop = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const alive = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => { stop.abort() }, this.#options.stall ?? STALL_MS)
      }
      try {
        alive()
        const response = await (this.#options.fetch ?? fetch)(url, { cache, signal: stop.signal, ...(ahead ? { priority: 'low' } : {}) })
        if (!response.ok) { why = `could not be read: the site answered ${String(response.status)}`; continue }
        const body = await bodyOf(response, alive)
        const bytes = gzip ? await ungzipped(body) : body
        if (await digestOf(bytes) === sha256) return bytes
        why = 'is not the file asked for: its SHA-256 differs'
      } catch (error) {
        why = `could not be read: ${stop.signal.aborted ? 'it stopped coming' : String((error as Error | undefined)?.message ?? error)}`
        break
      } finally {
        clearTimeout(timer)
      }
    }
    throw this.#failed(url, why)
  }
}

async function bodyOf (response: Response, alive: () => void): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (reader === undefined) return new Uint8Array(await response.arrayBuffer())
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    alive()
    chunks.push(value)
    length += value.length
  }
  if (chunks.length === 1) return chunks[0] as Uint8Array
  const whole = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    whole.set(chunk, at)
    at += chunk.length
  }
  return whole
}
