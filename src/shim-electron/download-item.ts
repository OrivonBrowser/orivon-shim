// A download of the app's own: what `will-download` hands its listeners, and what carries it out. The bytes are read
// through the page or the session, so the app can name where they go, watch them and stop them. A save path is
// written with `fs`, under a `.crdownload` name until the file is whole; a file with no save path, or one saved in
// `app.getPath('downloads')`, is handed to the browser too, which is what puts it in the person's downloads. In the
// folder of `session.setDownloadPath` a file the app did not name takes a name nothing there has (`name (1).ext`),
// since there is no dialog to ask the person whether to replace one.

import { handToBrowser } from './downloads-out.js'
import { EventEmitter } from './emitter.js'

export type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

/** The members of `fs.promises` a download writes with. */
export interface DownloadFile {
  /** As Node's: it may take only some of the bytes, and says how many. */
  write: (data: Uint8Array) => Promise<{ readonly bytesWritten: number }>
  close: () => Promise<void>
}

export interface DownloadFs {
  mkdir: (path: string, options: { recursive: true }) => Promise<unknown>
  open: (path: string, flags: 'w' | 'wx' | 'a') => Promise<DownloadFile>
  rename: (from: string, to: string) => Promise<void>
  rm: (path: string, options: { force: true }) => Promise<void>
  stat: (path: string) => Promise<{ readonly size: number }>
  truncate: (path: string, length: number) => Promise<void>
}

export interface DownloadRequest {
  /** The absolute address. */
  readonly url: string
  /** The name the link's `download` attribute gives. */
  readonly suggested?: string | undefined
  readonly userGesture: boolean
  /** Asks for the address. It is called before this request returns, so a `blob:` address revoked right after still reads. */
  readonly open: (signal: AbortSignal) => Promise<Response>
  /** The document a file is handed to the browser through. */
  readonly document: () => Document | undefined
  /** `session.setDownloadPath`, where the app set one. */
  readonly folder?: string | undefined
}

export interface DownloadDeps {
  readonly fs: () => DownloadFs | undefined
  /** `app.getPath('downloads')`. */
  readonly downloads: () => string
  readonly report: (error: unknown) => void
  readonly clock?: () => number
}

const PART = '.crdownload'
/** The most names tried for one file, so a folder that answers every name as taken ends the download. */
const MOST_NAMES = 1000
const TYPES: Readonly<Record<string, string>> = {
  'text/plain': 'txt', 'text/html': 'html', 'text/css': 'css', 'text/csv': 'csv', 'text/javascript': 'js',
  'application/json': 'json', 'application/pdf': 'pdf', 'application/zip': 'zip', 'application/xml': 'xml',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3', 'video/mp4': 'mp4'
}

const decoded = (text: string): string => { try { return decodeURIComponent(text) } catch { return text } }

/** The name `Content-Disposition` gives, or `''`. */
function nameIn (disposition: string): string {
  const extended = /(?:^|;)\s*filename\*\s*=\s*[\w-]*''([^;]*)/i.exec(disposition)
  if (extended !== null) return decoded(extended[1]!.trim())
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/i.exec(disposition)
  return plain === null ? '' : (plain[1]?.replace(/\\(.)/g, '$1') ?? plain[2] ?? '').trim()
}

/** The file name of a download: the answer's, else the link's, else the address's last part, else `download` with the type's ending. */
export function downloadName (url: string, disposition: string, suggested: string | undefined, mime: string): string {
  let name = nameIn(disposition) || (suggested ?? '')
  if (name === '' && /^https?:/i.test(url)) name = decoded(new URL(url).pathname.split('/').pop() ?? '')
  if (name === '') {
    const ending = TYPES[mime]
    name = ending === undefined ? 'download' : `download.${ending}`
  }
  return name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').replace(/^\.+/, '_')
}

// Under a symbol: `this` may be a wrapper of the item, and a listing shows none of it.
export const STATE = Symbol('orivon.electron.download')

export interface State {
  url: string
  chain: string[]
  filename: string
  mime: string
  disposition: string
  etag: string
  modified: string
  total: number
  received: number
  rate: number
  started: number
  ended: number
  gesture: boolean
  initiator: string
  state: DownloadState
  paused: boolean
  savePath: string
  dialog: unknown
  stop: AbortController
  /** Ends the wait of a paused download. */
  wake: () => void
  /** Set while the download is interrupted and can be taken up again (`interrupted-download.ts`). */
  again?: { resume: () => void, cancel: () => void } | undefined
}

export class DownloadItem extends EventEmitter {
  readonly [STATE]: State

  constructor (state: State) {
    super()
    this[STATE] = state
  }

  get savePath (): string { return this[STATE].savePath }
  set savePath (path: string) { this.setSavePath(path) }
  setSavePath (path: string): void { this[STATE].savePath = String(path) }
  getSavePath (): string { return this[STATE].savePath }
  setSaveDialogOptions (options: unknown): void { this[STATE].dialog = options }
  getSaveDialogOptions (): unknown { return this[STATE].dialog ?? {} }
  getURL (): string { return this[STATE].url }
  getURLChain (): string[] { return [...this[STATE].chain] }
  getFilename (): string { return this[STATE].filename }
  getMimeType (): string { return this[STATE].mime }
  /** The origin of the page whose link asked for it; `''` for a download main asked for. */
  getInitiatorOrigin (): string { return this[STATE].initiator }
  getContentDisposition (): string { return this[STATE].disposition }
  getETag (): string { return this[STATE].etag }
  getLastModifiedTime (): string { return this[STATE].modified }
  hasUserGesture (): boolean { return this[STATE].gesture }
  /** `0` where the answer does not say how long it is. */
  getTotalBytes (): number { return this[STATE].total }
  getReceivedBytes (): number { return this[STATE].received }
  getCurrentBytesPerSecond (): number { return this[STATE].state === 'progressing' ? this[STATE].rate : 0 }
  getPercentComplete (): number {
    const { total, received } = this[STATE]
    return total > 0 ? Math.min(100, Math.floor(received * 100 / total)) : -1
  }

  getStartTime (): number { return this[STATE].started }
  getEndTime (): number { return this[STATE].ended }
  getState (): DownloadState { return this[STATE].state }
  isPaused (): boolean { return this[STATE].paused }
  pause (): void { if (this[STATE].state === 'progressing') this[STATE].paused = true }
  /** `true` for a paused download, whose connection is kept, and an interrupted one that can be asked for again. */
  canResume (): boolean { return (this[STATE].paused && this[STATE].state === 'progressing') || this[STATE].again !== undefined }
  resume (): void {
    if (this[STATE].again !== undefined) { this[STATE].again.resume(); return }
    this[STATE].paused = false
    this[STATE].wake()
  }

  cancel (): void {
    const state = this[STATE]
    if (state.again !== undefined) { state.again.cancel(); return }
    if (state.state !== 'progressing') return
    state.state = 'cancelled'
    state.paused = false
    state.stop.abort()
    state.wake()
  }
}

/** The bytes of an answer, part by part. */
export async function * partsOf (response: Response, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader()
  if (reader === undefined) {
    const whole = new Uint8Array(await response.arrayBuffer())
    if (whole.length > 0) yield whole
    return
  }
  const stop = (): void => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** Writes all of `bytes`, or rejects with `ENOSPC` where no more goes in. */
export async function writeWhole (file: DownloadFile, bytes: Uint8Array): Promise<void> {
  for (let done = 0; done < bytes.length;) {
    const { bytesWritten } = await file.write(bytes.subarray(done))
    if (bytesWritten <= 0) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    done += bytesWritten
  }
}

/** The paths a download under way has taken. */
const taken = new Set<string>()

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code

const isThere = async (fs: DownloadFs, path: string): Promise<boolean> => await fs.stat(path).then(() => true, (error: unknown) => {
  if (codeOf(error) === 'ENOENT') return false
  throw error
})

/** The `at`th name for `path`: `name (at).ext`. */
function numbered (path: string, at: number): string {
  if (at === 0) return path
  const start = path.lastIndexOf('/') + 1
  const dot = path.lastIndexOf('.')
  const end = dot > start ? dot : path.length
  return `${path.slice(0, end)} (${String(at)})${path.slice(end)}`
}

/** Takes the first name for `path` with no file there and no download under way, and opens its part file, which only this download has. */
async function takeName (fs: DownloadFs, path: string): Promise<{ path: string, file: Awaited<ReturnType<DownloadFs['open']>> }> {
  for (let at = 0; at < MOST_NAMES; at++) {
    const name = numbered(path, at)
    if (taken.has(name) || await isThere(fs, name) || taken.has(name)) continue
    taken.add(name)
    try {
      return { path: name, file: await fs.open(name + PART, 'wx') }
    } catch (error) {
      taken.delete(name)
      if (codeOf(error) !== 'EEXIST') throw error
    }
  }
  throw new Error(`no free name to save ${path} as`)
}

/** Reads and writes `item` to its end. */
async function carryOut (deps: DownloadDeps, request: DownloadRequest, item: DownloadItem, response: Response): Promise<DownloadState> {
  const state = item[STATE]
  const clock = deps.clock ?? Date.now
  const downloads = deps.downloads().replace(/\/+$/, '')
  const chosen = state.savePath === '' && request.folder !== undefined ? `${request.folder.replace(/\/+$/, '')}/${state.filename}` : undefined
  let path = chosen ?? state.savePath
  const handed = path === '' || path.slice(0, path.lastIndexOf('/')) === downloads
  const fs = path === '' ? undefined : deps.fs()
  if (path !== '' && fs === undefined) throw new Error(`no file system to save ${path} with`)
  await fs?.mkdir(path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true })
  const named = chosen === undefined || fs === undefined ? undefined : await takeName(fs, chosen)
  if (named !== undefined) path = state.savePath = named.path
  const part = path + PART
  const file = named?.file ?? await fs?.open(part, 'w')
  const parts: Uint8Array[] = []
  let whole = false
  try {
    const began = clock()
    for await (const bytes of partsOf(response, state.stop.signal)) {
      while (state.paused) await new Promise<void>((resolve) => { state.wake = resolve })
      if (state.state !== 'progressing') break
      if (file !== undefined) await writeWhole(file, bytes)
      if (handed) parts.push(bytes)
      state.received += bytes.length
      state.rate = Math.round(state.received * 1000 / Math.max(1, clock() - began))
      item.emit('updated', event(), 'progressing')
    }
    whole = state.state === 'progressing' && (state.total === 0 || state.received >= state.total)
  } finally {
    await file?.close()
    if (!whole) {
      await fs?.rm(part, { force: true })
      if (named !== undefined) taken.delete(named.path)
    }
  }
  if (!whole) return state.state === 'cancelled' ? 'cancelled' : 'interrupted'
  if (named !== undefined && fs !== undefined) {
    try {
      // A file put there while this one was on its way stays too.
      const busy = async (): Promise<boolean> => await isThere(fs, path) || (path !== named.path && taken.has(path))
      for (let at = 1; at < MOST_NAMES && await busy(); at++) path = numbered(chosen!, at)
      if (await busy()) throw new Error(`no free name to save ${chosen!} as`)
      state.savePath = path
      await fs.rename(part, path)
    } finally {
      taken.delete(named.path)
    }
  } else {
    await fs?.rename(part, path)
  }
  const document = handed ? request.document() : undefined
  if (document !== undefined) {
    handToBrowser(document, path === '' ? state.filename : path.slice(path.lastIndexOf('/') + 1), new Blob(parts as BlobPart[], { type: state.mime }))
  }
  return 'completed'
}

/** The event object of an Electron listener. */
export function event (): { defaultPrevented: boolean, preventDefault: () => void } {
  const made = { defaultPrevented: false, preventDefault () { made.defaultPrevented = true } }
  return made
}

/**
 * Asks for the address, hands `session`'s listeners a `will-download` with the item and `contents`, and unless one of
 * them prevented it, carries the download out. Settles once it is over.
 */
export async function download (deps: DownloadDeps, session: EventEmitter, contents: unknown, request: DownloadRequest): Promise<void> {
  const clock = deps.clock ?? Date.now
  const stop = new AbortController()
  const answer = request.open(stop.signal).then((response) => ({ response, failed: undefined }), (failed: unknown) => ({ response: undefined, failed }))
  const { response, failed } = await answer
  const header = (name: string): string => response?.headers.get(name) ?? ''
  const mime = (header('content-type').split(';')[0] ?? '').trim().toLowerCase()
  const disposition = header('content-disposition')
  const final = response?.url === undefined || response.url === '' ? request.url : response.url
  const item = new DownloadItem({
    url: final,
    chain: final === request.url ? [request.url] : [request.url, final],
    filename: downloadName(final, disposition, request.suggested, mime),
    mime,
    disposition,
    etag: header('etag'),
    modified: header('last-modified'),
    total: header('content-encoding') === '' ? Number(header('content-length')) || 0 : 0,
    received: 0,
    rate: 0,
    started: clock() / 1000,
    ended: 0,
    gesture: request.userGesture,
    initiator: request.userGesture ? request.document()?.location?.origin ?? '' : '',
    state: 'progressing',
    paused: false,
    savePath: '',
    dialog: undefined,
    stop,
    wake: () => {}
  })
  const asked = event()
  try { session.emit('will-download', asked, item, contents) } catch (error) { deps.report(error) }
  // Prevented, it ends as cancelled, and says so.
  if (asked.defaultPrevented) item.cancel()
  let state: DownloadState = 'interrupted'
  try {
    if (item[STATE].state === 'cancelled') state = 'cancelled'
    else if (response !== undefined && response.ok) state = await carryOut(deps, request, item, response)
    else if (failed !== undefined) deps.report(failed)
  } catch (error) {
    state = item[STATE].state === 'cancelled' ? 'cancelled' : 'interrupted'
    if (state === 'interrupted') deps.report(error)
  }
  // Never within the event that started it.
  await Promise.resolve()
  if (state === 'cancelled') void response?.body?.cancel().catch(() => {})
  item[STATE].state = state
  item[STATE].ended = clock() / 1000
  try {
    if (state === 'interrupted') item.emit('updated', event(), 'interrupted')
    item.emit('done', event(), state)
  } catch (error) { deps.report(error) }
}
