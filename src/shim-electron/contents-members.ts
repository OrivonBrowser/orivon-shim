// The members of `webContents` that no part builds: finding text, typing and sending input, printing and saving, the
// scroll and selection calls, and the plain getters. Each does what a page can do of what the facts cases
// `exports-names.cjs` and `exports-page.cjs` record of Electron; what a page cannot do is left to the support rows,
// which make the member throw or reject by name.

import { handToBrowser } from './downloads-out.js'
import { addContentsLife } from './contents-life.js'
import { addContentsPictures } from './contents-pictures.js'
import { addContentsProperties } from './contents-properties.js'
import { createFinder, type FindRealm, type Finder, type FindOptions } from './find-in-page.js'
import { createInputSender, insertInto, PAGE_INPUT, type InputEvent, type InputRealm, type InputSender } from './input-events.js'
import { createReader, type ReadAddress } from './page-read.js'
import { pictureAt, type PictureKind } from './picture-at.js'
import { printPage, readPrintArguments } from './print-page.js'
import { checkSave, savePage, type SaveFs } from './save-page.js'
import { startDrag, type DragImage, type DragItem } from './start-drag.js'

interface ContentsShape {
  readonly id: number
  emit (name: string, ...args: unknown[]): boolean
  isLoading (): boolean
  reload (): void
  focus (): void
  executeJavaScript (code: string): Promise<unknown>
  send (channel: string, ...args: unknown[]): void
  readonly mainFrame?: { routingId?: unknown }
  readonly session?: { fetch?: (url: string, options?: object) => Promise<Response> }
}

interface Page {
  readonly document?: Document | undefined
  readonly print?: (() => void) | undefined
  readonly fetch?: typeof fetch | undefined
  readonly scrollTo?: ((x: number, y: number) => void) | undefined
}

export interface ContentsMemberDeps {
  /** A live `webContents`, whose prototype gets the members. */
  readonly tab: object
  readonly realmOf: (contents: unknown) => object | undefined
  /** The tab's realm, whose document starts a download. */
  readonly global: Page
  /** The ids of the pages views hold: their `getType()` is `'browserView'`. */
  readonly viewContents: () => readonly unknown[]
  readonly fs: () => { writeFile?: (path: string, data: string) => Promise<void> } | undefined
  /** The realm's `electron` module. */
  readonly electron: () => object
  /** A file of the app's, read at once; `undefined` where there is none. */
  readonly readFile: (path: string) => Uint8Array | undefined
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
  /** Bytes as the app's Node layer gives them: a `Buffer` where there is one. */
  readonly bytes: (data: Uint8Array) => unknown
  /** Ends a page's document (`contents-life.ts`). */
  readonly drop: (contents: object) => boolean
}

/** The name a download is saved as: what `Content-Disposition` asks for, else the address's last part. */
function fileNameOf (response: Response, url: string): string {
  const disposition = response.headers.get('content-disposition') ?? ''
  const named = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1]
  if (named !== undefined) {
    try { return decodeURIComponent(named) } catch { return named }
  }
  const last = url.split(/[?#]/)[0]?.split('/').pop() ?? ''
  return last === '' ? 'download' : last
}

/**
 * The deps of the runtime that composed last. The class of a `webContents` is one for every runtime of a realm, and a
 * realm runs one, so its members read these at each call.
 */
let current: ContentsMemberDeps
const installed = new WeakSet<object>()

export function addContentsMembers (given: ContentsMemberDeps): void {
  current = given
  const prototype = Object.getPrototypeOf(given.tab) as Record<string, any>
  if (installed.has(prototype)) return
  installed.add(prototype)
  const finders = new WeakMap<object, Finder>()
  const senders = new WeakMap<object, InputSender>()
  const kept = new WeakMap<object, { zoomMode: string, devToolsTitle: string, caret: boolean }>()

  const pageOf = (contents: ContentsShape): Page | undefined => current.realmOf(contents) as Page | undefined
  const documentOf = (contents: ContentsShape): Document | undefined => pageOf(contents)?.document
  const state = (contents: ContentsShape): { zoomMode: string, devToolsTitle: string, caret: boolean } => {
    let found = kept.get(contents)
    if (found === undefined) kept.set(contents, found = { zoomMode: 'default', devToolsTitle: 'Developer Tools', caret: false })
    return found
  }
  const finderOf = (contents: ContentsShape): Finder => {
    let finder = finders.get(contents)
    if (finder === undefined) {
      finder = createFinder(() => pageOf(contents) as FindRealm | undefined, current.task, (result) => {
        try { contents.emit('found-in-page', { preventDefault: () => {}, defaultPrevented: false }, result) } catch (error) { current.report(error) }
      })
      finders.set(contents, finder)
    }
    return finder
  }
  const later = <T>(run: () => T | Promise<T>): Promise<T> => new Promise<void>((resolve) => { current.task(resolve) }).then(run)

  /** Hands `blob` to the person as a download of the tab's. */
  const save = (blob: Blob, name: string): void => {
    const document = current.global.document
    if (document !== undefined) handToBrowser(document, name, blob, false)
  }

  /** Reads an address as the page of `contents` does, then as the app's own network does. */
  const readerOf = (contents: ContentsShape): ReadAddress => createReader({
    page: pageOf(contents)?.fetch?.bind(pageOf(contents)),
    network: contents.session?.fetch?.bind(contents.session)
  })

  const pictureOf = async (contents: ContentsShape, x: number, y: number, kind: PictureKind, inFrame?: Document): Promise<Uint8Array | null> => {
    const document = inFrame ?? documentOf(contents)
    return document === undefined ? null : await pictureAt(document, x, y, kind, readerOf(contents))
  }

  /** Puts the picture on the app's clipboard, which writes the system's at once, or at the next click where the browser asks for one. */
  const copyPicture = (contents: ContentsShape, x: number, y: number, kind: PictureKind, inFrame?: Document): void => {
    void (async () => {
      const bytes = await pictureOf(contents, x, y, kind, inFrame)
      if (bytes === null) return
      const module = current.electron() as { clipboard?: { writeImage: (image: unknown) => void }, nativeImage?: { createFromBuffer: (bytes: Uint8Array) => unknown } }
      const image = module.nativeImage?.createFromBuffer(bytes)
      if (image !== undefined) module.clipboard?.writeImage(image)
    })().catch((error: unknown) => { console.warn('webContents: the picture could not be copied.', error) })
  }

  const editSelection = (contents: ContentsShape, text: unknown): void => {
    const document = documentOf(contents)
    if (document !== undefined) insertInto(document, String(text))
  }

  const members: Record<string, unknown> = {
    findInPage (this: ContentsShape, text: string, options?: FindOptions) {
      if (typeof text !== 'string' || text === '') throw new TypeError('Must provide a non-empty search content')
      return finderOf(this).find(text, options)
    },
    stopFindInPage (this: ContentsShape, action?: string) { finderOf(this).stop(action) },
    insertText (this: ContentsShape, text: string) {
      return later(() => { editSelection(this, text) })
    },
    sendInputEvent (this: ContentsShape, event: InputEvent) {
      const apart = (pageOf(this) as { [PAGE_INPUT]?: (event: InputEvent) => void } | undefined)?.[PAGE_INPUT]
      if (apart !== undefined) { apart(event); return }
      let sender = senders.get(this)
      if (sender === undefined) senders.set(this, sender = createInputSender(() => pageOf(this) as InputRealm | undefined))
      sender.send(event)
    },
    replace (this: ContentsShape, text: string) { editSelection(this, text) },
    replaceMisspelling (this: ContentsShape, text: string) { editSelection(this, text) },
    adjustSelection (this: ContentsShape, { start = 0, end = 0 }: { start?: number, end?: number } = {}) {
      const field = documentOf(this)?.activeElement as HTMLInputElement | null | undefined
      if (typeof field?.selectionStart !== 'number') return
      field.setSelectionRange(Math.max(0, field.selectionStart + start), Math.max(0, (field.selectionEnd ?? field.selectionStart) + end))
    },
    centerSelection (this: ContentsShape) {
      const selection = documentOf(this)?.getSelection?.()
      const node = selection?.anchorNode
      const element = (node?.nodeType === 3 ? node.parentElement : node) as Element | null | undefined
      element?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    },
    scrollToTop (this: ContentsShape) { pageOf(this)?.scrollTo?.(0, 0) },
    scrollToBottom (this: ContentsShape) {
      const height = documentOf(this)?.documentElement.scrollHeight ?? 0
      pageOf(this)?.scrollTo?.(0, height)
    },
    executeJavaScriptInIsolatedWorld (this: ContentsShape, _world: number, scripts: ReadonlyArray<{ code?: unknown }>) {
      // One world here: the scripts run in order in the page's, and the last one's answer is the answer.
      return scripts.reduce<Promise<unknown>>((before, script) => before.then(() => this.executeJavaScript(String(script.code ?? ''))), Promise.resolve(undefined))
    },
    print (this: ContentsShape, options?: unknown, callback?: unknown) {
      const asked = readPrintArguments(options, callback)
      current.task(() => { printPage(pageOf(this), asked.options, asked.callback) })
    },
    savePage (this: ContentsShape, fullPath: string, saveType?: string) {
      return later(async () => {
        const { path, type } = checkSave(fullPath, saveType)
        const document = documentOf(this)
        const fs = current.fs()
        if (document === undefined || fs?.writeFile === undefined) throw new Error('savePage: the page has no document or no file system to save it to')
        await savePage({ document, read: readerOf(this), fs: fs as SaveFs }, path, type)
      })
    },
    downloadURL (this: ContentsShape, url: string, options?: { headers?: Record<string, string> }) {
      const fetcher = this.session?.fetch?.bind(this.session) ?? current.global.fetch
      if (fetcher === undefined) return
      void (async () => {
        const address = new URL(String(url), documentOf(this)?.baseURI).href
        const response = await fetcher(address, options?.headers === undefined ? {} : { headers: options.headers })
        if (!response.ok) throw new Error(`the server answered ${String(response.status)}`)
        save(await response.blob(), fileNameOf(response, address))
      })().catch((error: unknown) => { console.warn(`webContents.downloadURL: '${url}' was not downloaded.`, error) })
    },
    startDrag (this: ContentsShape, item: DragItem) {
      const images = (current.electron() as { nativeImage: { createFromPath: (path: string) => DragImage } }).nativeImage
      startDrag(item, { readFile: current.readFile, imageAt: (path) => images.createFromPath(path) })
    },
    saveVideoFrameAs (this: ContentsShape, x: number, y: number, inFrame?: Document) {
      void pictureOf(this, x, y, 'video', inFrame).then((bytes) => { if (bytes !== null) save(new Blob([bytes as BlobPart], { type: 'image/png' }), 'frame.png') }).catch(current.report)
    },
    copyImageAt (this: ContentsShape, x: number, y: number) { copyPicture(this, x, y, 'image') },
    copyVideoFrameAt (this: ContentsShape, x: number, y: number, inFrame?: Document) { copyPicture(this, x, y, 'video', inFrame) },
    sendToFrame (this: ContentsShape, frame: number | readonly number[], channel: string, ...args: unknown[]) {
      const id = Array.isArray(frame) ? frame[1] : frame
      const main = this.mainFrame?.routingId
      if (main !== undefined && id !== main) return false
      this.send(channel, ...args)
      return true
    },
    reloadIgnoringCache (this: ContentsShape) { this.reload() },
    getType (this: ContentsShape) { return current.viewContents().includes(this) ? 'browserView' : 'window' },
    // A tab is one process, which every page of the app is in.
    getOSProcessId (this: ContentsShape) { return (globalThis as { process?: { pid?: number } }).process?.pid ?? this.id },
    getProcessId (this: ContentsShape) { return this.id },
    isWaitingForResponse (this: ContentsShape) { return this.isLoading() },
    getMediaSourceId (this: ContentsShape) { return `web-contents-media-stream://${String(this.id)}` },
    getOrCreateDevToolsTargetId (this: ContentsShape) { return String(this.id).padStart(32, '0') },
    getAllSharedWorkers () { return [] },
    getBackgroundThrottling () { return true },
    getPrintersAsync () { return Promise.resolve([]) },
    getWebRTCIPHandlingPolicy () { return 'default' },
    getWebRTCUDPPortRange () { return { min: 0, max: 0 } },
    getZoomMode (this: ContentsShape) { return state(this).zoomMode },
    setZoomMode (this: ContentsShape, mode: string) { state(this).zoomMode = String(mode) },
    setVisualZoomLevelLimits () { return Promise.resolve() },
    getDevToolsTitle (this: ContentsShape) { return state(this).devToolsTitle },
    setDevToolsTitle (this: ContentsShape, title: string) { state(this).devToolsTitle = String(title) },
    isCaretBrowsingEnabled (this: ContentsShape) { return state(this).caret },
    setCaretBrowsingEnabled (this: ContentsShape, enabled: boolean) { state(this).caret = enabled === true }
  }
  addContentsPictures(prototype, () => ({ ...current, readerOf }))
  for (const [name, member] of Object.entries(members)) if (!(name in prototype)) prototype[name] = member
  addContentsProperties(prototype, (contents) => current.realmOf(contents))
  addContentsLife(prototype, () => current)
}
