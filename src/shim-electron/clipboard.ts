// Electron's `clipboard`, in the form of the version the app was built for: from Electron 44 it is the W3C shape
// (`read`, `write` and `has` over `ClipboardItem`s, every answer a promise), before it the synchronous text, HTML,
// image, RTF and buffer calls. Both sets of names exist either way. What is written reaches the system clipboard
// through `clipboard-system.ts`; what is read is `clipboard-mirror.ts`'s, filled from the system by `clipboard-read.ts`
// where the person allows. See README.md's Design notes.

import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { Buffer } from 'buffer'

import { BOOKMARK, ClipboardItem, type ClipboardValue } from './clipboard-item.js'
import { createMirror, textContents, type Contents, type Mirror, type MirrorDocument } from './clipboard-mirror.js'
import { createClipboardReader, type ClipboardReader } from './clipboard-read.js'
import { createSystemClipboard, type SystemDeps } from './clipboard-system.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

/** The part of a `NativeImage` the clipboard needs. */
export interface ClipboardImage {
  isEmpty: () => boolean
  toPNG: () => Uint8Array
}

export interface ClipboardDeps {
  readonly document: MirrorDocument & SystemDeps['document']
  readonly navigator: SystemDeps['navigator']
  readonly BrowserItem?: SystemDeps['BrowserItem']
  readonly images: { readonly createEmpty: () => ClipboardImage, readonly createFromBuffer: (bytes: Uint8Array) => ClipboardImage }
  /** The major version of the Electron the app was built for. */
  readonly electron: number
  readonly warn: (message: string, error?: unknown) => void
}

/** The version that made the clipboard asynchronous. */
export const ASYNC_FROM = 44

export type ElectronClipboard = Record<string, any>

/** The types an item keeps: the standard ones, `web <type>` and Electron's own; any other is left out, as Electron leaves it. */
const kept = (type: string): boolean => /^(text\/(plain|html|rtf)|image\/(png|svg\+xml))$/.test(type) || type.startsWith('web ') || type.startsWith('electron ')

const isText = (type: string): boolean => type.startsWith('text/')

const textOf = (value: string | Uint8Array | undefined): string => value === undefined ? '' : typeof value === 'string' ? value : Buffer.from(value).toString('utf8')

const bytesOf = (value: string | Uint8Array | undefined): Buffer => value === undefined ? Buffer.alloc(0) : Buffer.from(value as Uint8Array)

async function contentsOf (items: unknown): Promise<Contents> {
  const refused = (): TypeError => new TypeError('clipboard.write expects an array of ClipboardItem')
  if (!Array.isArray(items)) throw refused()
  const contents = new Map<string, string | Uint8Array>()
  for (const item of items as Array<Partial<ClipboardItem> | null>) {
    if (typeof item?.getType !== 'function' || !Array.isArray(item.types)) throw refused()
    for (const type of item.types.filter(kept)) {
      const value = await item.getType(type)
      if (!(value instanceof Blob)) contents.set(type, JSON.stringify(value))
      else contents.set(type, isText(type) || type === BOOKMARK ? await value.text() : new Uint8Array(await value.arrayBuffer()))
    }
  }
  return contents
}

function itemOf (contents: Contents): ClipboardItem {
  if (contents.size === 0) return ClipboardItem.empty()
  return new ClipboardItem(Object.fromEntries([...contents].map(([type, value]): [string, ClipboardValue] => {
    if (type === BOOKMARK) return [type, JSON.parse(textOf(value)) as ClipboardValue]
    return [type, new Blob([value as BlobPart], { type })]
  })))
}

/** A mirror that nothing fills but the writes: the selection clipboard of Linux, which a page cannot write. */
function selectionMirror (document: ClipboardDeps['document']): Mirror {
  let contents: Contents = new Map()
  // Selecting text is what puts it on that clipboard.
  document.addEventListener('selectionchange', () => {
    const text = document.getSelection?.()?.toString() ?? ''
    if (text !== '') contents = textContents(text)
  })
  return { read: () => contents, write: (next) => { contents = next }, settled: async () => {}, onReplaced: () => {}, follow: () => {}, copied: () => {} }
}

/** `clipboard` over `mirror`; `system` puts a write where other programs see it, `reader` fills the mirror from there. */
function facade (deps: ClipboardDeps, mirror: Mirror, system: (contents: Contents) => Promise<void>, reader?: ClipboardReader): ElectronClipboard {
  const { images } = deps
  const async = deps.electron >= ASYNC_FROM

  const write = (contents: Contents): Promise<void> => {
    mirror.write(contents)
    return system(contents)
  }
  /** A write of the older, synchronous names: nothing to wait for. */
  const put = (contents: Contents): void => { void write(contents) }
  /** What the mirror holds, after telling the reader that the app reads. */
  const now = (): Contents => {
    reader?.use()
    return mirror.read()
  }
  /** The same once what may be read has been, for the calls that answer a promise. */
  const settled = async (): Promise<Contents> => {
    reader?.use()
    await reader?.ready()
    await mirror.settled()
    return mirror.read()
  }
  const value = (type: string): string | Uint8Array | undefined => now().get(type)
  /** RTF and a buffer's formats never come from the system, so reading one does not say the app reads it. */
  const held = (type: string): string | Uint8Array | undefined => mirror.read().get(type)

  return {
    readText: async ? async () => textOf((await settled()).get('text/plain')) : () => textOf(value('text/plain')),
    writeText: async
      ? async (text: string) => { await write(textContents(String(text))) }
      : (text: string) => { put(textContents(String(text))) },
    read: async
      ? async () => [itemOf(await settled())]
      : (format: string) => textOf(value(String(format))),
    write: async
      ? async (items: unknown) => {
        const contents = await contentsOf(items)
        if (contents.size > 0) await write(contents)
      }
      : (data: { text?: string, html?: string, rtf?: string, image?: ClipboardImage, bookmark?: string }) => {
        const contents = new Map<string, string | Uint8Array>()
        if (data.text !== undefined) contents.set('text/plain', String(data.text))
        if (data.html !== undefined) contents.set('text/html', String(data.html))
        if (data.rtf !== undefined) contents.set('text/rtf', String(data.rtf))
        if (data.image !== undefined && !data.image.isEmpty()) contents.set('image/png', data.image.toPNG())
        if (data.bookmark !== undefined) contents.set(BOOKMARK, JSON.stringify({ title: String(data.bookmark), url: String(data.text ?? '') }))
        put(contents)
      },
    has: async
      ? async (type: string) => (await settled()).has(String(type))
      : (format: string) => now().has(String(format)),
    clear: () => { put(textContents('')); mirror.write(new Map()) },

    readHTML: () => textOf(value('text/html')),
    writeHTML: (markup: string) => { put(new Map([['text/html', String(markup)]])) },
    readRTF: () => textOf(held('text/rtf')),
    writeRTF: (text: string) => { put(new Map([['text/rtf', String(text)]])) },
    readImage: () => {
      const bytes = value('image/png') ?? value('image/jpeg')
      return bytes === undefined ? images.createEmpty() : images.createFromBuffer(bytesOf(bytes))
    },
    writeImage: (image: ClipboardImage) => { if (!image.isEmpty()) put(new Map([['image/png', image.toPNG()]])) },
    readBuffer: (format: string) => bytesOf(held(String(format))),
    writeBuffer: (format: string, buffer: Uint8Array) => {
      if (!(buffer instanceof Uint8Array)) throw new TypeError('buffer must be a node Buffer')
      const type = String(format)
      put(new Map([[type, isText(type) ? textOf(buffer) : new Uint8Array(buffer)]]))
    },
    availableFormats: () => [...now().keys()]
  }
}

/** Each call reads as its name, in a bundle too. */
function named (calls: ElectronClipboard): ElectronClipboard {
  for (const [name, call] of Object.entries(calls)) {
    // orivon:locked-global -- a function of the clipboard object built here
    Object.defineProperty(call as object, 'name', { value: name })
  }
  return calls
}

/** Before Electron 44 each call takes, last, which clipboard it means; where its place is, by the call. */
const TYPE_AT: Readonly<Record<string, number>> = {
  readText: 0, writeText: 1, write: 1, has: 1, clear: 0, readHTML: 0, writeHTML: 1, readRTF: 0, writeRTF: 1, readImage: 0, writeImage: 1,
  availableFormats: 0, writeBuffer: 2
}

function takeType (known: ElectronClipboard, selection: ElectronClipboard): void {
  for (const [name, at] of Object.entries(TYPE_AT)) {
    const own = known[name] as (...args: unknown[]) => unknown
    const theirs = selection[name] as (...args: unknown[]) => unknown
    known[name] = (...args: unknown[]) => (args[at] === 'selection' ? theirs : own)(...args)
    // orivon:locked-global -- a function of the clipboard object built here
    Object.defineProperty(known[name] as object, 'name', { value: name })
  }
}

export function createClipboard (deps: ClipboardDeps, made?: (mirror: Mirror, atFocus: ClipboardReader['atFocus']) => void): ElectronClipboard {
  let writing = (): boolean => false
  const mirror = createMirror({ document: deps.document, navigator: deps.navigator, writing: () => writing() })
  const system = createSystemClipboard(deps)
  writing = system.writing
  mirror.onReplaced(() => { system.drop() })

  const reader = createClipboardReader({ document: deps.document, navigator: deps.navigator, mirror, waiting: system.pending })
  made?.(mirror, reader.atFocus)
  const known = named(facade(deps, mirror, system.write, reader))
  const other = named(facade(deps, selectionMirror(deps.document), async () => {}))
  if (deps.electron < ASYNC_FROM) takeType(known, other)
  const selection = refusingProxy(other, (member) => notConsidered(`clipboard.selection.${member}`), REFUSED_MEMBERS.clipboard ?? [])
  Object.defineProperty(known, 'selection', { value: selection, enumerable: true })
  return refusingProxy(known, (member) => notConsidered(`clipboard.${member}`), REFUSED_MEMBERS.clipboard ?? [])
}
