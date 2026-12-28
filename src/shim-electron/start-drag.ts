// `webContents.startDrag(item)` in a page. An app calls it from main while its page's `dragstart` is being
// dispatched: the listener calls `preventDefault()` and sends main a message. A page cannot start a drag of its own
// after that event, so the shim fills the drag the browser is already making: `dragstart` is watched, a message sent
// during it reaches main at once (`ipc.ts`), and a `preventDefault()` is held back until the dispatch ends, then
// applied only if no `startDrag` came. The first file goes on the drag as `DownloadURL`, which the browser drops onto a
// folder or another program. A drop inside the app is told the files by the shim, as the browser drops none that a page
// put on a drag: `dataTransfer.files`, `items` and `types` of its drag events answer them.

import { typeOfPath } from './file-response.js'
import { markOf, setMark } from './realm-mark.js'

export interface DragItem {
  readonly file?: string
  readonly files?: readonly string[]
  readonly icon?: unknown
}

export interface DragImage {
  isEmpty: () => boolean
  getSize: () => { width: number, height: number }
  toDataURL: () => string
  toBitmap: () => Uint8Array
}

export interface DragDeps {
  readonly readFile: (path: string) => Uint8Array | undefined
  /** `nativeImage.createFromPath`. */
  readonly imageAt: (path: string) => DragImage
}

interface Transfer {
  clearData: () => void
  setData: (type: string, value: string) => void
  setDragImage: (image: Element, x: number, y: number) => void
  effectAllowed: string
  readonly types: readonly string[]
}

/** Marks a drag as one of `startDrag`'s. */
const MARK = 'application/x-orivon-start-drag'

interface DragEventLike {
  readonly dataTransfer: Transfer | null
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation: () => void
  readonly defaultPrevented: boolean
}

interface DragRealm {
  readonly addEventListener?: (type: string, listener: (event: any) => void, capture?: boolean) => void
  readonly document?: Document | undefined
  readonly URL?: typeof URL
  readonly Blob?: typeof Blob
  readonly File?: typeof File
  readonly ImageData?: typeof ImageData
  readonly setTimeout?: (run: () => void, ms: number) => unknown
}

interface Gesture {
  readonly event: DragEventLike
  readonly realm: DragRealm
  started: boolean
  /** Applies what the page asked: `preventDefault` if no drag was filled. */
  readonly end: () => void
}

let current: Gesture | undefined
/** On a page's realm whose drags are watched. */
const WATCHED = Symbol('orivon.electron.drags')
/** The files of the drag under way, until it ends. */
let carried: File[] | undefined

/** Whether a `dragstart` is being dispatched, when a message to main is delivered within it. */
export const draggingNow = (): boolean => current !== undefined

/** Watches the drags of `realm`'s page; once per realm. */
export function watchDrags (realm: object | undefined): void {
  const page = realm as DragRealm | undefined
  if (page?.addEventListener === undefined || markOf(page, WATCHED) !== undefined) return
  setMark(page, WATCHED)
  page.addEventListener('dragstart', (event: DragEventLike) => { begin(event, page) }, true)
  page.addEventListener('dragstart', () => { current?.end() })
  for (const type of ['dragenter', 'dragover', 'drop']) page.addEventListener(type, showFiles, true)
  page.addEventListener('dragend', () => { carried = undefined }, true)
}

/** Has a drag event over a page of the app answer the files the drag carries. */
function showFiles (event: { readonly dataTransfer: Transfer | null }): void {
  const transfer = event.dataTransfer
  const files = carried
  if (files === undefined || transfer === null || !transfer.types.includes(MARK)) return
  const list = Object.assign([...files], { item: (at: number) => files[at] ?? null })
  const items = files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file }))
  for (const [name, value] of [['files', list], ['items', items], ['types', ['Files']]] as const) {
    // orivon:locked-global -- `transfer` is a drag's `DataTransfer`, never a page global; configurable
    Object.defineProperty(transfer, name, { configurable: true, get: () => value })
  }
}

function begin (event: DragEventLike, realm: DragRealm): void {
  current?.end()
  let prevented = false
  const prevent = event.preventDefault.bind(event)
  const stop = event.stopPropagation.bind(event)
  const stopNow = event.stopImmediatePropagation.bind(event)
  const gesture: Gesture = {
    event,
    realm,
    started: false,
    end: () => {
      if (current !== gesture) return
      current = undefined
      if (prevented && !gesture.started) prevent()
    }
  }
  current = gesture
  try {
    Object.defineProperty(event, 'preventDefault', { configurable: true, value: () => { prevented = true } })
    Object.defineProperty(event, 'defaultPrevented', { configurable: true, get: () => prevented })
    // A listener that stops the event keeps it from the last listener, so the drag is settled here.
    Object.defineProperty(event, 'stopPropagation', { configurable: true, value: () => { stop(); gesture.end() } })
    Object.defineProperty(event, 'stopImmediatePropagation', { configurable: true, value: () => { stopNow(); gesture.end() } })
  } catch {
    current = undefined
    return
  }
  // A dispatch that never reaches the last listener, with nothing above to say so, ends before the next task.
  realm.setTimeout?.(() => { if (current === gesture) current = undefined }, 0)
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const typeOf = (name: string): string => typeOfPath(name) || 'application/octet-stream'

/** The picture that follows the pointer: the icon drawn on a canvas, which needs no load. */
function setIcon (gesture: Gesture, icon: DragImage): void {
  const { document, ImageData: Data, setTimeout: later } = gesture.realm
  if (icon.isEmpty() || document === undefined || Data === undefined) return
  const { width, height } = icon.getSize()
  const bitmap = icon.toBitmap()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const pixels = new Uint8ClampedArray(width * height * 4)
  // `toBitmap` answers blue, green, red, alpha, the colours premultiplied by the alpha; a canvas takes them straight.
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = bitmap[at + 3] ?? 0
    const straight = (value: number): number => alpha === 0 ? 0 : (value * 255) / alpha
    pixels.set([straight(bitmap[at + 2] ?? 0), straight(bitmap[at + 1] ?? 0), straight(bitmap[at] ?? 0), alpha], at)
  }
  canvas.getContext('2d')?.putImageData(new Data(pixels, width, height), 0, 0)
  canvas.style.cssText = 'position: fixed; left: -10000px; top: 0;'
  document.documentElement.appendChild(canvas)
  gesture.event.dataTransfer?.setDragImage(canvas, Math.floor(width / 2), Math.floor(height / 2))
  later?.(() => { canvas.remove() }, 0)
}

export function startDrag (item: DragItem, deps: DragDeps): void {
  if (typeof item !== 'object' || item === null) throw new TypeError(`Error processing argument at index 0, conversion failure from ${String(item)}`)
  const { icon } = item
  if (icon === undefined || icon === null) throw new Error('\'icon\' parameter is required')
  let image = icon as DragImage
  if (typeof icon === 'string') {
    image = deps.imageAt(icon)
    if (image.isEmpty()) throw new Error(`Failed to load image from path '${icon}'`)
  }
  const paths = item.files ?? (typeof item.file === 'string' ? [item.file] : [])
  if (paths.length === 0) throw new Error('Must specify either \'file\' or \'files\' option')
  const gesture = current
  const transfer = gesture?.event.dataTransfer
  if (gesture === undefined || transfer === null || transfer === undefined) {
    console.warn('webContents.startDrag: a page can only start a drag while its dragstart event is being dispatched, so call it from the handler of a message the listener sends, with no await before it.')
    return
  }
  const { File: PageFile, Blob: PageBlob, URL: PageURL } = gesture.realm
  if (PageFile === undefined || PageBlob === undefined || PageURL === undefined) return
  const files = paths.map((path) => {
    const bytes = deps.readFile(path)
    if (bytes === undefined) return undefined
    const name = nameOf(path)
    return new PageFile([bytes as BlobPart], name, { type: typeOf(name) })
  }).filter((file) => file !== undefined)
  if (files.length === 0) {
    console.warn(`webContents.startDrag: no file of ${paths.join(', ')} could be read.`)
    return
  }
  gesture.started = true
  transfer.clearData()
  transfer.effectAllowed = 'copy'
  carried = files as File[]
  transfer.setData(MARK, '')
  const first = files[0] as File
  const address = PageURL.createObjectURL(new PageBlob([first], { type: first.type }))
  transfer.setData('DownloadURL', `${first.type}:${first.name.replace(/:/g, '_')}:${address}`)
  setIcon(gesture, image)
  // The drop may be read well after the drag began.
  gesture.realm.setTimeout?.(() => { PageURL.revokeObjectURL(address) }, 10 * 60_000)
}
