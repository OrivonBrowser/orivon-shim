// What the clipboard holds as far as a page can know it: what the app wrote, what was copied or cut on its page, and
// what was last pasted into it. A page cannot read the system clipboard on its own, so this is what `clipboard`'s
// reads answer. What another program copied is in it only once it has been pasted.

import { Buffer } from 'buffer'

/** The clipboard by type: text as a string, everything else as bytes. */
export type Contents = ReadonlyMap<string, string | Uint8Array>

export interface MirrorDocument extends Pick<EventTarget, 'addEventListener'> {
  readonly defaultView?: Pick<EventTarget, 'addEventListener'> | null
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

export interface MirrorDeps {
  readonly document: MirrorDocument
  /** `true` while the shim's own copy is under way, which is not the page's. */
  readonly writing: () => boolean
}

export function createMirror ({ document, writing }: MirrorDeps): Mirror {
  let contents: Contents = new Map()
  let pending: Promise<void> = Promise.resolve()
  const replaced: Array<() => void> = []
  const replace = (next: Contents): void => {
    contents = next
    for (const run of replaced) run()
  }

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

  for (const type of ['copy', 'cut']) {
    document.addEventListener(type, () => {
      if (writing()) return
      const text = selected(document)
      if (text !== '') replace(textContents(text))
    }, true)
    // After the page's own listeners: one that put its data on the event and stopped the browser's has said what was copied.
    document.defaultView?.addEventListener(type, (event) => {
      const { clipboardData, defaultPrevented } = event as ClipboardEventLike
      if (writing() || !defaultPrevented || clipboardData === null || clipboardData === undefined) return
      const next = transferred(clipboardData)
      if (next.size > 0) replace(next)
    })
  }

  return {
    read: () => contents,
    write: (next) => { contents = next },
    settled: async () => { await pending },
    onReplaced: (run) => { replaced.push(run) }
  }
}
