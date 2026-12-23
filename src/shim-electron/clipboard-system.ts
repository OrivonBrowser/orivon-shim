// How what an app writes reaches the system clipboard. Text and HTML go through the page's own copy
// (`execCommand('copy')` with a listener that fills the event), which is synchronous and needs no more than a click.
// Images and custom types go through `navigator.clipboard.write`. A write the browser refuses, for want of a click or
// of the focus, is made again at the next click or key press, unless something has been copied or the page has lost the
// focus meanwhile: the person may then have copied in another program, and that must not be written over.

import { unheard, type Contents } from './clipboard-mirror.js'

interface CopyEventLike extends Event {
  readonly clipboardData?: { setData: (type: string, value: string) => void } | null
}

export interface SystemDeps {
  readonly document: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {
    readonly defaultView?: Pick<EventTarget, 'addEventListener'> | null
    execCommand?: (command: string) => boolean
  }
  readonly navigator: { readonly clipboard?: Partial<Pick<Clipboard, 'write' | 'writeText'>> }
  /** The page's `ClipboardItem`, not the shim's. */
  readonly BrowserItem?: (new (items: Record<string, Blob>) => unknown) | undefined
  readonly warn: (message: string, error?: unknown) => void
}

export interface SystemClipboard {
  /** Puts `contents` on the system clipboard, now or at the next click. Never rejects. */
  write: (contents: Contents) => Promise<void>
  /** `true` while the shim's own `copy` event is under way. */
  writing: () => boolean
  /** Forgets a write that is still waiting for a click. */
  drop: () => void
  /** `true` while a write waits for a click or for the browser's answer. */
  pending: () => boolean
}

/** What a page may put on the clipboard of others beside text: PNG, and a custom type named `web <type>`. */
const forItem = (type: string): boolean => type === 'text/plain' || type === 'text/html' || type === 'image/png' || type.startsWith('web ')

/** How long a write waits for the browser's answer before the app is answered all the same. */
const ANSWER_MS = 1000

export function createSystemClipboard (deps: SystemDeps): SystemClipboard {
  const { document, navigator, warn } = deps
  let copying = false
  let waiting: Contents | undefined

  /** The page's own copy, carrying `contents`' text types; `false` where the browser refuses it. */
  function copy (contents: Contents): boolean {
    if (typeof document.execCommand !== 'function') return false
    let filled = false
    const fill = (event: Event): void => {
      const data = (event as CopyEventLike).clipboardData
      if (data === null || data === undefined) return
      event.preventDefault()
      event.stopImmediatePropagation()
      for (const [type, value] of contents) if (typeof value === 'string' && !type.startsWith('web ')) data.setData(type, value)
      filled = true
    }
    copying = true
    document.addEventListener('copy', fill, { capture: true })
    try {
      return document.execCommand('copy') && filled
    } catch {
      return false
    } finally {
      document.removeEventListener('copy', fill, { capture: true })
      copying = false
    }
  }

  /** Every type through the async clipboard; `false` where it cannot be or the browser refuses. */
  async function writeItem (contents: Contents): Promise<boolean> {
    const clipboard = navigator.clipboard
    const Item = deps.BrowserItem
    if (clipboard?.write === undefined || Item === undefined) return false
    const parts: Record<string, Blob> = {}
    for (const [type, value] of contents) if (forItem(type)) parts[type] = new Blob([value as BlobPart], { type })
    if (Object.keys(parts).length === 0) return false
    try {
      await unheard(clipboard.write).call(clipboard, [new Item(parts) as ClipboardItem])
      return true
    } catch (error) {
      warn('clipboard: the browser refused the copy', error)
      return false
    }
  }

  function attempt (contents: Contents): Promise<void> {
    waiting = undefined
    const rich = [...contents.keys()].some((type) => type === 'image/png' || type.startsWith('web '))
    const text = contents.get('text/plain')
    if (!rich) {
      // Bytes of a type of the app's own have no way out: the mirror alone holds them, and what is copied stays.
      if (![...contents.values()].some((value) => typeof value === 'string')) return Promise.resolve()
      if (copy(contents)) return Promise.resolve()
      waiting = contents
      if (typeof text !== 'string' || navigator.clipboard?.writeText === undefined) {
        warn('clipboard: the browser refused the copy; it is made at the next click')
        return Promise.resolve()
      }
      // Without a click the browser may refuse, or hold the call while it asks the person: the app is not kept waiting.
      unheard(navigator.clipboard.writeText).call(navigator.clipboard, text).then(
        () => { if (waiting === contents) waiting = undefined },
        (error: unknown) => { warn('clipboard.writeText: the browser refused the copy; it is made at the next click', error) })
      return Promise.resolve()
    }
    // The text first, at once: what follows can take longer than the click that allows it.
    if (typeof text === 'string') copy(contents)
    waiting = contents
    const written = writeItem(contents).then((done) => { if (done && waiting === contents) waiting = undefined })
    return Promise.race([written, new Promise<void>((resolve) => { setTimeout(resolve, ANSWER_MS) })])
  }

  const retry = (): void => { if (waiting !== undefined) void attempt(waiting) }
  document.addEventListener('pointerdown', retry, true)
  document.addEventListener('keydown', retry, true)
  document.defaultView?.addEventListener('blur', () => { waiting = undefined })

  return {
    async write (contents) {
      try {
        await attempt(contents)
      } catch (error) {
        warn('clipboard: the browser refused the copy', error)
      }
    },
    writing: () => copying,
    drop: () => { waiting = undefined },
    pending: () => waiting !== undefined
  }
}
