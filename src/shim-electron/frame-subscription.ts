// The frames of a page as it changes: what `beginFrameSubscription` hands its callback and what an offscreen window
// paints. A page is not told when it was painted, so what may change its look is listened to, a picture is taken
// (`page-picture.ts`) and a frame goes out where the pixels differ from the last one's. Taking a picture is work of
// the page's own thread, so half of the time is always the page's.

import type { Pixels } from './image-codecs.js'
import type { Area } from './page-picture.js'

export interface FrameSource {
  /** The page's window, which another document may have replaced since the last frame. */
  readonly view: () => (Window & typeof globalThis) | undefined
  /** Whether the page has no window here though a picture of it can be taken: it is then looked at as one that seems still. */
  readonly apart?: (() => boolean) | undefined
  readonly take: () => Promise<Pixels | null>
  readonly deliver: (pixels: Pixels, dirty: Area) => void
  /** The most frames a second. */
  readonly rate: () => number
  readonly report: (error: unknown) => void
}

export interface FrameWatch {
  /** Sends the next picture whole, changed or not. */
  readonly refresh: () => void
  readonly stop: () => void
}

/** How often a page that seems still is looked at: a frame or a shadow tree in it changes unheard. */
const STILL = 500

const HEARD = ['scroll', 'input', 'change', 'focusin', 'focusout', 'pointerover', 'pointerdown', 'pointerup', 'keyup', 'load', 'resize', 'transitionrun', 'transitionend', 'animationstart', 'animationend', 'toggle', 'fullscreenchange']

/** The smallest box that holds every pixel in which the two differ; `undefined` where none does. */
export function changedArea (before: Pixels | undefined, after: Pixels): Area | undefined {
  const { width, height } = after
  if (before === undefined || before.width !== width || before.height !== height) return { x: 0, y: 0, width, height }
  const old = new Uint32Array(before.data.buffer, before.data.byteOffset, width * height)
  const now = new Uint32Array(after.data.buffer, after.data.byteOffset, width * height)
  let left = width
  let right = -1
  let top = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    const row = y * width
    let first = 0
    while (first < width && old[row + first] === now[row + first]) first++
    if (first === width) continue
    let last = width - 1
    while (old[row + last] === now[row + last]) last--
    if (top === -1) top = y
    bottom = y
    left = Math.min(left, first)
    right = Math.max(right, last)
  }
  return top === -1 ? undefined : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** The part of `pixels` inside `area`. */
export function partOf (pixels: Pixels, area: Area): Pixels {
  const data = new Uint8Array(area.width * area.height * 4)
  for (let row = 0; row < area.height; row++) {
    const from = ((area.y + row) * pixels.width + area.x) * 4
    data.set(pixels.data.subarray(from, from + area.width * 4), row * area.width * 4)
  }
  return { width: area.width, height: area.height, data }
}

/** Whether the page changes by itself: an animation or a video runs, or a canvas may be drawn on. */
function moves ({ document }: Window): boolean {
  if ((document.getAnimations?.() ?? []).some((animation) => animation.playState === 'running')) return true
  if (document.querySelector('canvas') !== null) return true
  return Array.from(document.querySelectorAll('video')).some((video) => !video.paused && !video.ended)
}

/** Whether the page holds what no listener on its document hears. */
const holdsUnheard = ({ document }: Window): boolean => document.querySelector('iframe, frame, object, embed') !== null || Array.from(document.querySelectorAll('*')).some((element) => element.shadowRoot !== null)

export function watchFrames (source: FrameSource): FrameWatch {
  let stopped = false
  let changed = true
  let whole = true
  let last: Pixels | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let resting = false
  let heard: { readonly document: Document, readonly undo: () => void } | undefined

  const schedule = (delay: number): void => {
    clearTimeout(timer)
    timer = setTimeout(() => { void turn() }, delay)
  }
  const wake = (): void => {
    changed = true
    if (resting && !stopped) { resting = false; schedule(0) }
  }
  const listen = (view: Window & typeof globalThis): void => {
    if (heard?.document === view.document) return
    heard?.undo()
    const { document } = view
    const observer = new view.MutationObserver(wake)
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    for (const type of HEARD) view.addEventListener(type, wake, { capture: true, passive: true })
    heard = {
      document,
      undo: () => {
        observer.disconnect()
        for (const type of HEARD) view.removeEventListener(type, wake, { capture: true })
      }
    }
    changed = true
  }

  const turn = async (): Promise<void> => {
    if (stopped) return
    const from = performance.now()
    const view = source.view()
    let drew = 0
    try {
      if (view === undefined ? source.apart?.() === true : (view.document ?? null) !== null) {
        if (view !== undefined) listen(view)
        if (view === undefined || changed || moves(view)) {
          changed = false
          const pixels = await source.take()
          drew = performance.now() - from
          // A stop while the picture was taken ends it: the callback is the app's no more.
          if (stopped as boolean) return
          if (pixels !== null) {
            const dirty = whole ? { x: 0, y: 0, width: pixels.width, height: pixels.height } : changedArea(last, pixels)
            last = pixels
            whole = false
            if (dirty !== undefined) source.deliver(pixels, dirty)
          }
        } else {
          resting = true
          changed = holdsUnheard(view)
        }
      }
    } catch (error) {
      source.report(error)
      if (drew === 0) { stop(); return }
    }
    if (!stopped) schedule(resting || view === undefined ? STILL : Math.max(drew, 1000 / Math.max(1, source.rate()) - drew))
    if (resting && changed) resting = false
  }
  const stop = (): void => {
    stopped = true
    clearTimeout(timer)
    heard?.undo()
    heard = undefined
  }
  schedule(0)
  return { refresh: () => { whole = true; wake() }, stop }
}
