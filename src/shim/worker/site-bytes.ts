// What the site serves a program, read and checked: one file at one address or in several parts, archives of many files, and
// the program itself, which may have a gzip copy. The page reads them (../child-process/in-page.ts), or the Worker of the
// program's kernel does (runtime-spawn-wasix.ts).

import { createCallQueue } from '../limit-retry.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { digestOf } from '../wasix/kernel/programs/prepare.js'
import { isShared, shareBytes, withOwnBytes } from '../wasix/shared-bytes.js'
import { ungzipped } from './gzip-copy.js'
import type { ServedArchive, ServedFile } from './protocol.js'

export const ANOTHER_FILE = 'is not the file asked for: its SHA-256 differs'

/** Answers read at once: a browser stops answering for minutes where tens of thousands are asked of it together. */
const MOST_AT_ONCE = 64
const inLine = createCallQueue(MOST_AT_ONCE)

const unavailable = (message: string): Error => Object.assign(new Error(message), { code: 'unavailable' })
const unread = (error: unknown): string => `could not be read: ${String((error as Error | undefined)?.message ?? error)}`
const refusedWith = ({ status }: Response): string => `could not be read: the site answered ${String(status)}`

async function asked (url: string, what: string, cache?: RequestCache): Promise<Response> {
  try {
    return await fetch(url, cache === undefined ? undefined : { cache })
  } catch (error) {
    throw unavailable(`${what} ${unread(error)}`)
  }
}

/** The site's answer at `url`, or a refusal that names it. */
async function answerOf (url: string): Promise<Response> {
  const answer = await asked(url, url)
  if (!answer.ok) throw unavailable(`${url} ${refusedWith(answer)}`)
  return answer
}

/** Told of the bytes of an answer as they come. */
export type Arrived = (bytes: number) => void

/** `answer` read to its end by chunks, each told of. */
async function countedIn (answer: Response, arrived: Arrived): Promise<Uint8Array> {
  const reader = answer.body?.getReader()
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader?.read() ?? { done: true, value: undefined }
    if (done) return joined(chunks)
    chunks.push(value)
    arrived(value.length)
  }
}

/** The bytes of an answer, or why there are none. */
async function bytesIn (answer: Response, arrived?: Arrived): Promise<Uint8Array | string> {
  if (!answer.ok) return refusedWith(answer)
  if (arrived !== undefined) return await countedIn(answer, arrived).catch(unread)
  return await answer.arrayBuffer().then((read) => new Uint8Array(read), unread)
}

/**
 * What `read` gives, which is the file that `sha256` names or nobody has it. What the browser keeps is used with no request,
 * and asked of the server again where it is not the file, or is none. With `readChecks` it is `read` that finds out whether it is.
 */
async function checked (sha256: string, what: string, read: (cache: RequestCache) => Promise<Uint8Array | string>, readChecks = false): Promise<Uint8Array> {
  let why = ''
  for (const cache of ['force-cache', 'reload'] as const) {
    const bytes = await read(cache)
    if (typeof bytes !== 'string' && (readChecks || await digestOf(bytes) === sha256)) return bytes
    why = typeof bytes === 'string' ? bytes : ANOTHER_FILE
  }
  throw unavailable(`${what} ${why}`)
}

export function joined (parts: readonly Uint8Array[]): Uint8Array {
  const [only] = parts
  if (only !== undefined && parts.length === 1) return only
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  parts.reduce((at, part) => { whole.set(part, at); return at + part.length }, 0)
  return whole
}

/** The bytes at `urls`, one after another, which are together what `sha256` says or nobody has them; of a gzip copy (`gzip`), what it holds. */
export async function siteBytes (urls: readonly string[], sha256: string, what: string, { arrived, gzip }: { readonly arrived?: Arrived | undefined, readonly gzip?: boolean | undefined } = {}): Promise<Uint8Array> {
  return await checked(sha256, what, async (cache) => {
    const parts = await Promise.all(urls.map(async (url) => await inLine(async () => await bytesIn(await asked(url, what, cache), arrived))))
    const refused = parts.find((part) => typeof part === 'string')
    if (refused !== undefined) return refused
    const whole = joined(parts as Uint8Array[])
    return gzip === true ? await ungzipped(whole).catch(unread) : whole
  })
}

/** `bytes` where the page and every kernel it hands them to hold them once; where memory cannot be shared, as they came. */
export const keptOnce = (bytes: Uint8Array): Uint8Array => typeof SharedArrayBuffer === 'undefined' || isShared(bytes) ? bytes : shareBytes(bytes)

// ---- A program

/** What a program's bytes are, piece by piece: with it each is checked as it comes, and the program is there a moment after its last byte. */
export interface Sums {
  /** All of the program's bytes. */
  readonly length: number
  /** The bytes of each piece but the last. */
  readonly size: number
  /** Each piece's SHA-256, in order. */
  readonly sha256: readonly string[]
}

/** The SHA-256 of bytes that may lie in shared memory: an engine makes it on the thread that asks, half a second for each 256 MB. */
export type Digest = (bytes: Uint8Array) => Promise<string>
export const digestHere: Digest = async (bytes) => await withOwnBytes(bytes, digestOf)

/** The bytes of `answer` where every piece is the one that is named, in memory a page and its Workers share where there is any; or why there are none. */
async function checkedAsItComes (answer: Response, { length, size, sha256 }: Sums, digest: Digest, arrived?: Arrived): Promise<Uint8Array | string> {
  const reader = answer.body?.getReader()
  if (reader === undefined) return ANOTHER_FILE
  const whole = typeof SharedArrayBuffer === 'undefined' ? new Uint8Array(length) : new Uint8Array(new SharedArrayBuffer(length))
  const checks: Array<Promise<boolean>> = []
  let at = 0
  const checkUpTo = (end: number): void => {
    for (let piece = checks.length; piece < sha256.length && (piece + 1 < sha256.length ? (piece + 1) * size : length) <= end; piece++) {
      const check = digest(whole.subarray(piece * size, Math.min((piece + 1) * size, length))).then((found) => found === sha256[piece])
      // One that fails is heard below, unless the bytes stop before.
      check.catch(() => {})
      checks.push(check)
    }
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (at + value.length > length) { void reader.cancel().catch(() => {}); return ANOTHER_FILE }
      whole.set(value, at)
      at += value.length
      arrived?.(value.length)
      checkUpTo(at)
    }
  } catch (error) { return unread(error) }
  return at === length && (await Promise.all(checks)).every((is) => is) ? whole : ANOTHER_FILE
}

/** Every answer's bytes in order, as one. */
function inOrder (answers: readonly Response[]): ReadableStream<Uint8Array> {
  let at = 0
  let from: ReadableStreamDefaultReader<Uint8Array> | undefined
  return new ReadableStream({
    pull: async (to) => {
      for (;;) {
        from ??= answers[at++]?.body?.getReader()
        if (from === undefined) { to.close(); return }
        const { value } = await from.read()
        if (value !== undefined) { to.enqueue(value); return }
        from = undefined
      }
    }
  })
}

/** The answers as one that can be compiled as it comes. A single one is itself: of that the engine keeps what it compiled for the next visit. */
function wholeOf (answers: readonly Response[]): Response {
  const [only] = answers
  return only !== undefined && answers.length === 1 ? only : new Response(inOrder(answers), { headers: { 'content-type': 'application/wasm' } })
}

/** The site's answer to a program at `urls`, to be compiled as it comes. Nothing of it is checked yet. */
export const programAnswer = async (urls: readonly string[]): Promise<Response> => wholeOf(await Promise.all(urls.map(answerOf)))

/** A gzip copy's answer, unpacked as it arrives. As in ./gzip-copy.ts, its first bytes tell whether the browser has unpacked it already, and no header does. */
async function unpacked (copy: Response): Promise<Response> {
  if (!copy.ok || copy.body === null) return copy
  const from = copy.body.getReader()
  const begun: Array<Uint8Array<ArrayBuffer>> = []
  let held = 0
  while (held < 2) {
    const { value } = await from.read()
    if (value === undefined) break
    begun.push(value)
    held += value.length
  }
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull: async (to) => {
      const next = begun.shift() ?? (await from.read()).value
      if (next === undefined) to.close()
      else to.enqueue(next)
    },
    cancel: async (reason) => { await from.cancel(reason) }
  })
  const [first, second] = joined(begun)
  const packed = first === 0x1f && second === 0x8b
  if (packed && typeof DecompressionStream === 'undefined') throw unavailable('this browser unpacks no gzip copy')
  return new Response(packed ? body.pipeThrough(new DecompressionStream('gzip')) : body, { headers: { 'content-type': 'application/wasm' } })
}

/** The gzip copy at `url` in place of a program whose answers the server did not compress; undefined where they are, or there is none. */
async function lighter (plain: readonly Response[], url: string): Promise<Response | undefined> {
  if (typeof DecompressionStream === 'undefined' || plain.some((answer) => !answer.ok || answer.headers.has('content-encoding'))) return undefined
  const copy = await fetch(url).catch(() => undefined)
  if (copy?.ok !== true || copy.body === null) return undefined
  for (const answer of plain) void answer.body?.cancel().catch(() => {})
  return await unpacked(copy)
}

export interface ProgramFrom {
  readonly urls: readonly string[]
  readonly sha256: string
  /** Its gzip copy; with `gzipOnly` the site serves that and nothing at `urls`. */
  readonly gzip?: string | undefined
  readonly gzipOnly?: boolean | undefined
  readonly sums?: Sums | undefined
  /** Who makes the digests of the pieces. */
  readonly digest?: Digest
  /** Given the answer itself, to read beside the bytes, which are then read of a copy. */
  readonly seen?: (answer: Response) => void
  /** Told of the program's bytes as they come, those of a compressed copy as they are unpacked. */
  readonly arrived?: Arrived
}

/** A program's bytes, checked as `siteBytes` checks a file's. A copy that is not the program is not asked for again: the program is. */
export async function programBytes ({ urls, sha256, gzip, gzipOnly, sums, digest = digestHere, seen, arrived }: ProgramFrom, what: string): Promise<Uint8Array> {
  return await checked(sha256, what, async (cache) => await inLine(async () => {
    const answers = gzip !== undefined && gzipOnly === true
      ? [await unpacked(await asked(gzip, what, cache))]
      : await Promise.all(urls.map(async (url) => await asked(url, what, cache)))
    const light = gzip === undefined || gzipOnly === true || cache === 'reload' ? undefined : await lighter(answers, gzip)
    const refused = answers.find((answer) => !answer.ok)
    if (refused !== undefined) return refusedWith(refused)
    const answer = light ?? wholeOf(answers)
    const body = seen === undefined ? answer : answer.clone()
    seen?.(answer)
    return sums === undefined ? await bytesIn(body, arrived) : await checkedAsItComes(body, sums, digest, arrived)
  }), sums !== undefined)
}

// ---- The files of a start

/** `path` as `ServedFile` has it: from the root of the app's files, or absolute for a file the program brings outside them. */
export const servedPathOf = (path: string): string => path.startsWith(`${VIRTUAL_ROOT}/`) ? path.slice(VIRTUAL_ROOT.length + 1) : path

/** One file of an archive, a view of its bytes: nothing is copied. */
export function fileIn (bytes: Uint8Array, { path, offset, size }: ServedArchive['files'][number]): Uint8Array {
  if (offset + size > bytes.length) throw unavailable(`${path} lies past the end of its archive, which holds ${String(bytes.length)} bytes`)
  return bytes.subarray(offset, offset + size)
}

export const filesIn = ({ bytes, files }: ServedArchive): ServedFile[] =>
  files.map((file) => ({ path: file.path, bytes: fileIn(bytes, file), ...(file.mode === undefined ? {} : { mode: file.mode }) }))
