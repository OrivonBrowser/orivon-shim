// What the clipboard holds as far as a page can know it: what the app wrote, what was copied or cut on a page of the
// app's, by the browser or by `navigator.clipboard`, and what was last pasted into one. A page cannot read the system
// clipboard on its own, so this is what `clipboard`'s reads answer. What another program copied is in it only once it
// has been pasted.

import { Buffer } from 'buffer'

/** The clipboard by type: text as a string, everything else as bytes. */
export type Contents = ReadonlyMap<string, string | Uint8Array>

export interface MirrorDocument extends Pick<EventTarget, 'addEventListener'> {
  readonly defaultView?: (Pick<EventTarget, 'addEventListener'> & Partial<Pick<EventTarget, 'removeEventListener'>>) | null
  getSelection?: () => { toString: () => string } | null
  readonly activeElement?: unknown
}

export interface Mirror {
  read: () => Contents
  write: (contents: Contents) => void
  /** Resolves once what the last paste holds has been read: a pasted file is read in a later task. */
  settled: () => Promise<void>
  /** Runs `run` when the page's own copy, cut or paste replaces the clipboard. */
  onReplaced: (run: () => void) => void
  /** Hears the copies, cuts and pastes of one more page of the app's. A page already heard is left as it is. */
  follow: (page: MirrorPage) => void
  /** What a page that cannot be heard from here says it copied (`isolated-agent.ts`). */
  copied: (contents: Contents) => void
}

export interface MirrorPage {
  readonly document?: MirrorDocument | undefined
  readonly navigator?: { readonly clipboard?: unknown } | undefined
}

/** The mirror of a tab's `clipboard`, by the tab's realm: the pages the window model opens are followed by it. */
export const MIRRORS = new WeakMap<object, Mirror>()

type Method = (this: unknown, ...args: any[]) => unknown

const NATIVES = new WeakMap<Method, Method>()

/** `method`, or the browser's own where `method` is one this module put in its place: what the shim writes is not heard. */
export const unheard = <T extends (...args: any[]) => unknown>(method: T): T => (NATIVES.get(method as Method) ?? method) as T

/** The text types and the PNG of what a page gave `navigator.clipboard.write`. */
async function itemContents (items: unknown): Promise<Contents> {
  const contents = new Map<string, string | Uint8Array>()
  for (const item of Array.from(items as ArrayLike<{ types: readonly string[], getType: (type: string) => Promise<Blob> }>)) {
    for (const type of item.types) {
      if (type.startsWith('text/')) contents.set(type, await (await item.getType(type)).text())
      else if (type === 'image/png') contents.set(type, new Uint8Array(await (await item.getType(type)).arrayBuffer()))
    }
  }
  return contents
}

/** `native` that says what it wrote, by `read`, once the browser has taken it. */
function heard (native: Method, read: (given: unknown) => Promise<Contents>, wrote: (contents: Promise<Contents>) => void): Method {
  const call: Method = function (this: unknown, ...args: unknown[]): unknown {
    const written = native.apply(this, args)
    void Promise.resolve(written).then(() => { wrote(read(args[0])) }, () => {})
    return written
  }
  NATIVES.set(call, native)
  return call
}

/** Has `writeText` and `write` of `clipboard` say what they wrote. */
function hearWrites (clipboard: { writeText?: unknown, write?: unknown }, wrote: (contents: Promise<Contents>) => void): void {
  const { writeText, write } = clipboard as { writeText?: Method, write?: Method }
  const member = (value: Method): PropertyDescriptor => ({ configurable: true, enumerable: true, writable: true, value })
  if (typeof writeText === 'function') Object.defineProperty(clipboard, 'writeText', member(heard(writeText, async (text) => textContents(String(text)), wrote)))
  if (typeof write === 'function') Object.defineProperty(clipboard, 'write', member(heard(write, itemContents, wrote)))
}

/** The part of a `DataTransfer` this reads. */
interface Transfer {
  readonly types?: ArrayLike<string>
  getData: (type: string) => string
  readonly files?: ArrayLike<{ type: string, arrayBuffer: () => Promise<ArrayBuffer> }>
}

interface ClipboardEventLike extends Event {
  readonly clipboardData?: Transfer | null
}

export function textContents (text: string, html = ''): Contents {
  const contents = new Map<string, string>([['text/plain', text]])
  if (html !== '') contents.set('text/html', html)
  return contents
}

function transferred (data: Transfer): Map<string, string | Uint8Array> {
  const contents = new Map<string, string | Uint8Array>()
  const types = data.types === undefined ? ['text/plain'] : Array.from(data.types)
  for (const type of types) {
    if (type === 'Files') continue
    const value = data.getData(type)
    if (value !== '') contents.set(type, value)
  }
  return contents
}

/** The text a copy of the page takes by itself: the selection, or that of the field with the focus. */
function selected (document: MirrorDocument): string {
  const field = document.activeElement as { value?: unknown, selectionStart?: unknown, selectionEnd?: unknown } | null | undefined
  if (typeof field?.value === 'string' && typeof field.selectionStart === 'number' && typeof field.selectionEnd === 'number') {
    const inField = field.value.slice(field.selectionStart, field.selectionEnd)
    // A field that keeps the focus with nothing marked in it leaves the copy to what is marked on the page.
    if (inField !== '') return inField
  }
  return document.getSelection?.()?.toString() ?? ''
}

/** The marked part of the page as HTML, or nothing where the copy is of a field's text. */
function htmlOf (document: MirrorDocument): string {
  const field = document.activeElement as { value?: unknown, selectionStart?: unknown, selectionEnd?: unknown } | null | undefined
  if (typeof field?.value === 'string' && typeof field.selectionStart === 'number' && field.selectionStart !== field.selectionEnd) return ''
  const selection = document.getSelection?.() as { rangeCount?: number, getRangeAt?: (index: number) => { cloneContents: () => Node } } | null | undefined
  const holder = (document as { createElement?: (name: string) => Element }).createElement?.('div')
  if (holder === undefined || selection?.getRangeAt === undefined || (selection.rangeCount ?? 0) === 0) return ''
  holder.append(selection.getRangeAt(0).cloneContents())
  // Plain text marked in one element has no markup of its own.
  return holder.firstElementChild === null ? '' : holder.innerHTML
}

export interface MirrorDeps {
  readonly document: MirrorDocument
  readonly navigator?: MirrorPage['navigator']
  /** `true` while the shim's own copy is under way, which is not the page's. */
  readonly writing: () => boolean
}

export function createMirror ({ document, navigator, writing }: MirrorDeps): Mirror {
  let contents: Contents = new Map()
  let pending: Promise<void> = Promise.resolve()
  const replaced: Array<() => void> = []
  const followed = new WeakSet<object>()
  const replace = (next: Contents): void => {
    contents = next
    for (const run of replaced) run()
  }

  function follow ({ document, navigator }: MirrorPage): void {
    if (document === undefined || followed.has(document)) return
    followed.add(document)

    // Capture phase on the document runs before any listener the app registers, so one that stops propagation
    // cannot hide a paste or a copy.
    document.addEventListener('paste', (event) => {
      const data = (event as ClipboardEventLike).clipboardData
      if (data === null || data === undefined) return
      const next = transferred(data)
      const files = Array.from(data.files ?? [])
      replace(next)
      // A file is read after the event, where `DataTransfer` no longer answers but the file still does.
      pending = Promise.all(files.filter((file) => file.type !== '').map(async (file) => {
        next.set(file.type, Buffer.from(await file.arrayBuffer()))
      })).then(() => {}, () => {})
    }, true)

    // After the page's own listeners: one that put its data on the event and stopped the browser's has said what was copied.
    const last = (event: Event): void => {
      const { clipboardData, defaultPrevented } = event as ClipboardEventLike
      if (writing() || !defaultPrevented || clipboardData === null || clipboardData === undefined) return
      const next = transferred(clipboardData)
      if (next.size > 0) replace(next)
    }
    for (const type of ['copy', 'cut']) {
      document.addEventListener(type, () => {
        if (writing()) return
        // Added again at each event, so it stands behind every listener the page has put on the window by now.
        document.defaultView?.removeEventListener?.(type, last)
        document.defaultView?.addEventListener(type, last)
        const text = selected(document)
        if (text === '') return
        replace(textContents(text, htmlOf(document)))
      }, true)
    }

    const clipboard = navigator?.clipboard
    if (typeof clipboard === 'object' && clipboard !== null) {
      hearWrites(clipboard, (written) => {
        pending = written.then((next) => { if (next.size > 0) replace(next) }, () => {})
      })
    }
  }

  follow({ document, navigator })

  return {
    read: () => contents,
    write: (next) => { contents = next },
    settled: async () => { await pending },
    onReplaced: (run) => { replaced.push(run) },
    follow,
    copied: replace
  }
}
