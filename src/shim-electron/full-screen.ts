// `BrowserWindow.setFullScreen`, `setSimpleFullScreen` and `setKiosk` of the window that is the tab. A page may show
// itself full screen, but the browser lets it only just after a click or a key: a call with none keeps the wish and
// acts on the next one.

import type { RealmGlobal } from './seams.js'

interface FullScreenDocument {
  readonly fullscreenElement?: unknown
  readonly documentElement?: { requestFullscreen?: () => unknown } | null
  exitFullscreen?: () => unknown
  addEventListener?: (type: string, listener: () => void, capture?: boolean) => void
  removeEventListener?: (type: string, listener: () => void, capture?: boolean) => void
}

const GESTURES = ['click', 'keydown'] as const

export interface FullScreen {
  set (on: boolean): void
}

/** `page` answers the document shown full screen; `gestures`, the one whose clicks and keys a waiting wish acts on. */
export function createFullScreen (page: () => RealmGlobal | undefined, gestures: () => RealmGlobal | undefined = page): FullScreen {
  let waiting: (() => void) | undefined
  const forget = (): void => { waiting?.(); waiting = undefined }
  const enter = (document: FullScreenDocument): void => {
    const request = document.documentElement?.requestFullscreen
    if (typeof request !== 'function') return
    const later = (): void => {
      if (waiting !== undefined) return
      const act = (): void => { forget(); enter(document) }
      const heard = (gestures()?.document as unknown as FullScreenDocument | undefined) ?? document
      for (const type of GESTURES) heard.addEventListener?.(type, act, true)
      waiting = () => { for (const type of GESTURES) heard.removeEventListener?.(type, act, true) }
    }
    try {
      void Promise.resolve(request.call(document.documentElement)).then(undefined, later)
    } catch {
      later()
    }
  }
  return {
    set: (on) => {
      const document = page()?.document as unknown as FullScreenDocument | undefined
      if (document === undefined) return
      forget()
      if (on) {
        if (document.fullscreenElement === null || document.fullscreenElement === undefined) enter(document)
      } else if (document.fullscreenElement !== null && document.fullscreenElement !== undefined) {
        void Promise.resolve(document.exitFullscreen?.()).then(undefined, () => {})
      }
    }
  }
}
