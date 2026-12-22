// `shell.openPath` and `shell.showItemInFolder`: a tab reaches no program or file manager of the person's computer, so
// a file the app can read is handed to the browser. A type the browser shows without running anything opens in a tab;
// any other is saved as a download. A page's own markup and scripts are never opened: they would run as the site.

import { createPageLayer, type LayerRealm, type LayerTheme } from './page-layer.js'

export interface OpenPathFs {
  stat: (path: string) => Promise<{ isFile: () => boolean }>
  readFile: (path: string) => Promise<Uint8Array>
}

export interface OpenPathDeps {
  readonly open: (url: string, target: string, features: string) => unknown
  readonly fs: () => OpenPathFs | undefined
  /** The realm's window, for its document, `Blob` and object URLs. */
  readonly realm: LayerRealm & {
    readonly Blob?: typeof Blob
    readonly URL?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>
    readonly setTimeout?: (run: () => void, ms: number) => unknown
  }
  readonly theme: () => LayerTheme
}

/** Electron's text for a path it could not open. */
export const OPEN_FAILED = 'Failed to open path'

/** Long enough for the tab or the download to have read the bytes. */
const HELD_MS = 60_000

/** The types that open in a tab, by extension: none of them runs code. Text of any kind is shown as plain text. */
const SHOWN: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', opus: 'audio/ogg',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', m4v: 'video/mp4',
  pdf: 'application/pdf',
  txt: 'text/plain;charset=utf-8', log: 'text/plain;charset=utf-8', md: 'text/plain;charset=utf-8', csv: 'text/plain;charset=utf-8', json: 'text/plain;charset=utf-8'
}

const nameOf = (path: string): string => path.replace(/\/+$/, '').split('/').pop() ?? ''

export function createOpenPath (deps: OpenPathDeps): { openPath: (path: string) => Promise<string>, showItemInFolder: (path: string) => void } {
  const bytesOf = async (path: string): Promise<Uint8Array | undefined> => {
    const fs = deps.fs()
    if (fs === undefined || typeof path !== 'string' || path === '') return undefined
    try {
      if (!(await fs.stat(path)).isFile()) return undefined
      return await fs.readFile(path)
    } catch {
      return undefined
    }
  }

  /** Hands `bytes` to the browser: a tab for a type it shows, a download for any other or where `save` asks for one. */
  const hand = (name: string, bytes: Uint8Array, save: boolean): boolean => {
    const { Blob: Make, URL: urls, document, setTimeout: later } = deps.realm
    if (Make === undefined || urls === undefined || document === undefined) return false
    const type = save ? undefined : SHOWN[name.slice(name.lastIndexOf('.') + 1).toLowerCase()]
    const url = urls.createObjectURL(new Make([new Uint8Array(bytes)], { type: type ?? 'application/octet-stream' }))
    if (type !== undefined) {
      deps.open(url, '_blank', 'noopener,noreferrer')
    } else {
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
    }
    later?.call(deps.realm, () => { urls.revokeObjectURL(url) }, HELD_MS)
    return true
  }

  const notice = (name: string, bytes: Uint8Array): void => {
    const document = deps.realm.document
    if (document === undefined) return
    const box = document.createElement('div')
    const text = document.createElement('p')
    text.textContent = `${name} is kept inside this app`
    const save = document.createElement('button')
    save.textContent = 'Save a copy'
    const close = document.createElement('button')
    close.textContent = 'Close'
    box.append(text, save, close)
    const layer = createPageLayer(deps.realm, deps.theme()).open(box, {
      modal: true,
      css: 'dialog.layer > div { padding: 16px; } dialog.layer button { margin-inline-end: 8px; }',
      onDismiss: () => { layer.close() }
    })
    save.addEventListener('click', () => { hand(name, bytes, true); layer.close() })
    close.addEventListener('click', () => { layer.close() })
  }

  return {
    async openPath (path) {
      const bytes = await bytesOf(path)
      if (bytes === undefined) return OPEN_FAILED
      try {
        return hand(nameOf(path), bytes, false) ? '' : OPEN_FAILED
      } catch {
        return OPEN_FAILED
      }
    },
    showItemInFolder (path) {
      // Electron shows nothing for a path that is not there.
      void bytesOf(path).then((bytes) => { if (bytes !== undefined) notice(nameOf(path), bytes) })
        .catch((error: unknown) => { console.warn('shell.showItemInFolder', error) })
    }
  }
}
