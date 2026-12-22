// The page and every frame of it that it can reach, those added later and those that load another document included.
// A frame of another origin, or one inside a shadow tree, is not reached; a frame the shim added is the page of a
// window or a view of its own and is not taken.

import { OWN_FRAMES } from './web-frame-main.js'

/** Where a frame is in the page. */
export interface FramePlace {
  /** The `<iframe>` elements from the page down to the frame; none for the page itself. */
  readonly frames: readonly any[]
  /** A point of the frame's viewport in the page's. */
  point (x: number, y: number): { x: number, y: number }
}

type Undo = () => void

function placeOf (frames: readonly any[]): FramePlace {
  return {
    frames,
    point: (x, y) => {
      for (let at = frames.length - 1; at >= 0; at--) {
        const frame = frames[at]
        const box = frame.getBoundingClientRect()
        const style = frame.ownerDocument.defaultView?.getComputedStyle(frame)
        const scaleX = box.width / frame.offsetWidth || 1
        const scaleY = box.height / frame.offsetHeight || 1
        x = box.left + (frame.clientLeft + (parseFloat(style?.paddingLeft) || 0) + x) * scaleX
        y = box.top + (frame.clientTop + (parseFloat(style?.paddingTop) || 0) + y) * scaleY
      }
      return { x, y }
    }
  }
}

/** `true` for a node that is a frame or holds one. */
const bearsFrame = (node: any): boolean => node.nodeName === 'IFRAME' || node.nodeName === 'FRAME' || node.querySelector?.('iframe, frame') != null

/** Runs `attach` on the page and on each frame in reach, and answers what takes all of it off. */
export function inEveryFrame (page: any, attach: (window: any, place: FramePlace) => Undo): Undo {
  const watch = (window: any, frames: readonly any[]): Undo => {
    const document = window.document
    const place = placeOf(frames)
    let detach = attach(window, place)
    let root = document?.documentElement
    const inner = new Map<any, { readonly document: unknown, readonly undo: Undo }>()

    const drop = (frame: any): void => {
      try { inner.get(frame)?.undo() } catch { /* its frame is gone */ }
      inner.delete(frame)
    }
    const scan = (): void => {
      const found = new Set<any>(Array.from(document?.querySelectorAll?.(OWN_FRAMES) ?? []))
      for (const frame of [...inner.keys()]) if (!found.has(frame)) drop(frame)
      for (const frame of found) {
        let loaded: any
        try { loaded = frame.contentDocument } catch { loaded = null }
        if (inner.get(frame)?.document === loaded) continue
        drop(frame)
        try {
          if (loaded != null) inner.set(frame, { document: loaded, undo: watch(frame.contentWindow, [...frames, frame]) })
        } catch { /* another origin */ }
      }
    }
    // A frame's window is new with each document it loads.
    const onLoad = (event: any): void => {
      if (event.target?.nodeName === 'IFRAME' || event.target?.nodeName === 'FRAME') scan()
    }
    const listen = (): void => { document?.addEventListener?.('load', onLoad, true) }

    const Observer = window.MutationObserver ?? page.MutationObserver
    const observer = Observer === undefined || document == null
      ? undefined
      : new Observer((records: any[]) => {
        // `document.open` replaces the root and takes every listener with it.
        if (document.documentElement !== root) {
          root = document.documentElement
          detach()
          detach = attach(window, place)
          listen()
          scan()
        } else if (records.some((record) => [...record.addedNodes, ...record.removedNodes].some(bearsFrame))) scan()
      })
    observer?.observe(document, { subtree: true, childList: true })
    listen()
    scan()

    return () => {
      observer?.disconnect()
      document?.removeEventListener?.('load', onLoad, true)
      for (const frame of [...inner.keys()]) drop(frame)
      detach()
    }
  }
  return watch(page, [])
}
