// Fills the mirror from the system's clipboard, where the person lets the site read it. Electron's reads answer at once
// and the web answers later, after a question, so nothing here is waited for by a synchronous call: the clipboard is
// read in the background and the next call finds it. Nothing is read before the app used a function that reads, and the
// person is asked only at such a call that follows a click.

import { Buffer } from 'buffer'
import type { Contents, Mirror, MirrorDocument } from './clipboard-mirror.js'
import { FOCUS_WAIT_MS } from './focus-order.js'
import { clicked, permission, type AskRealm } from './web-ask.js'

export interface ReaderDeps {
  readonly document: MirrorDocument
  readonly navigator: AskRealm['navigator']
  readonly mirror: Mirror
  /** `true` while a write of the app still waits for a click: the system does not hold it yet. */
  readonly waiting: () => boolean
}

export interface ClipboardReader {
  /** Says the app used a function that reads the clipboard. */
  use: () => void
  /** Resolves once the reads already allowed have answered. A question put to the person is not waited for. */
  ready: () => Promise<void>
  /**
   * Where the app has read and may read: the read a focus brings, over within `FOCUS_WAIT_MS`, for the focus events to
   * wait on. Otherwise `undefined`, and they wait for nothing.
   */
  atFocus: () => Promise<void> | undefined
}

/** The types both a page's `read` and the mirror hold; the mirror keeps any other as it was. */
const SHARED = ['text/plain', 'text/html', 'image/png']

interface Item { readonly types: readonly string[], getType: (type: string) => Promise<Blob> }

async function contentsOf (items: readonly Item[]): Promise<Contents> {
  const contents = new Map<string, string | Uint8Array>()
  for (const item of items) {
    for (const type of item.types.filter((each) => SHARED.includes(each))) {
      const blob = await item.getType(type)
      const value = type.startsWith('text/') ? await blob.text() : new Uint8Array(await blob.arrayBuffer())
      if (value.length > 0) contents.set(type, value)
    }
  }
  return contents
}

const lines = (value: string | Uint8Array | undefined): string => typeof value === 'string' ? value.replaceAll('\r\n', '\n') : ''

const print = (contents: Contents): string => JSON.stringify([...contents].map(([type, value]) => [type, typeof value === 'string' ? value : Buffer.from(value).toString('base64')]))

export function createClipboardReader ({ document, navigator, mirror, waiting }: ReaderDeps): ClipboardReader {
  const realm: AskRealm = { navigator }
  const clipboard = (navigator as { clipboard?: { read?: () => Promise<readonly Item[]> } } | undefined)?.clipboard
  let used = false
  let asked = false
  /** Whether the last look found reading allowed. */
  let granted = false
  /** The latest look at the permission, after which an allowed read is under way. */
  let looking: Promise<void> = Promise.resolve()
  /** The read under way with the permission granted. A read that asks the person is apart: it may never answer. */
  let reading: Promise<void> | undefined
  /** What the system held when the mirror last agreed with it. */
  let seen: { of: Contents, print: string } | undefined

  /** Takes what the system holds, unless it is the copy the mirror already has, which keeps what a page cannot read. */
  function take (system: Contents): void {
    const own = mirror.read()
    const found = print(system)
    let same: boolean
    if (seen?.of === own) same = seen.print === found
    else {
      const mine = SHARED.filter((type) => (own.get(type)?.length ?? 0) > 0)
      // The browser rewrites HTML and images, so the text says whether it is the same copy, else the types held.
      if (mine.includes('text/plain')) same = lines(system.get('text/plain')) === lines(own.get('text/plain'))
      else if (mine.length > 0) same = mine.length === system.size && mine.every((type) => system.has(type))
      else same = own.size === 0 ? system.size === 0 : seen === undefined || seen.print === found
    }
    if (!same) mirror.copied(system)
    seen = { of: mirror.read(), print: found }
  }

  async function readNow (): Promise<void> {
    const before = mirror.read()
    try {
      if (clipboard?.read === undefined) return
      const system = await contentsOf(await clipboard.read())
      // A copy, a paste or a write meanwhile is newer than this answer.
      if (mirror.read() === before && !waiting()) take(system)
    } catch {
      // Refused, or the page lost the focus: the mirror stays.
    }
  }

  const read = (): Promise<void> => {
    reading ??= readNow().finally(() => { reading = undefined })
    return reading
  }

  /**
   * Reads where the person has allowed it. Where they have not, and `ask` says the call follows a click, the first such
   * read puts the browser's question; a site that is blocked is refused without one.
   */
  async function look (ask: boolean): Promise<void> {
    const found = await permission(realm, 'clipboard-read')
    granted = found?.state === 'granted'
    if (found === undefined) return
    if (granted) void read()
    else if (ask && !asked) {
      asked = true
      // The question takes the focus, and a page without it cannot read: once it is answered, read again.
      void readNow().then(async () => { await look(false) })
    }
  }

  const refresh = (): void => { void look(false) }
  /** After the event's own work, when the system holds what was copied. */
  const later = (): void => { setTimeout(refresh, 0) }

  return {
    use () {
      if (clipboard?.read === undefined) return
      if (!used) {
        used = true
        document.defaultView?.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', () => {
          if ((document as { visibilityState?: string }).visibilityState === 'visible') refresh()
        })
        for (const type of ['copy', 'cut', 'paste']) document.addEventListener(type, later, true)
      }
      looking = look(clicked(realm))
    },
    async ready () {
      await looking
      await reading
    },
    atFocus () {
      if (!granted) return undefined
      looking = look(false)
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, FOCUS_WAIT_MS) })
      return Promise.race([looking.then(async () => { await reading }), late]).finally(() => { clearTimeout(timer) })
    }
  }
}
