// Where a page's `<webview>` element stands in its page, for the guest that is laid over it (`webview-guests.ts`): its
// box, how much of it the page shows, and what of the page's own is drawn over it. Read again at every frame, since
// anything the page does may move it.

import { frameZoom } from './frame-box.js'

export interface Box { readonly x: number, readonly y: number, readonly width: number, readonly height: number }

/** The element's box, in the page's own pixels. */
export interface TagBox extends Box {
  /** `false` where the page draws nothing there: `display: none`, `visibility: hidden`, no size, not in the document. */
  readonly shown: boolean
  readonly opacity: number
  /** The page takes the pointer from it (`pointer-events: none`), as a page does while a divider beside it is dragged. */
  readonly through: boolean
  /** The part its scrolling ancestors leave of it. */
  readonly visible: Box
  /** The boxes of the page's own elements over it: a menu, a dialog. */
  readonly covers: readonly Box[]
}

type View = Window & typeof globalThis

/** Where in the element the page is asked what is on top, on each axis. */
const SAMPLES = [0.02, 0.26, 0.5, 0.74, 0.98] as const

export function meet (one: Box, two: Box): Box {
  const x = Math.max(one.x, two.x)
  const y = Math.max(one.y, two.y)
  return { x, y, width: Math.max(0, Math.min(one.x + one.width, two.x + two.width) - x), height: Math.max(0, Math.min(one.y + one.height, two.y + two.height) - y) }
}

const boxOf = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { x: left, y: top, width, height }
}

const around = (element: Element): Element | null => element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host ?? null

const holds = (outer: Box, inner: Box): boolean =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height

/** What is on top at a point of the page's own: a guest of the tab's page is in the same document, and so is a window's page. */
const topAt = (document: Document, x: number, y: number): Element | undefined =>
  document.elementsFromPoint(x, y).find((each) => !Array.from(each.attributes).some(({ name }) => name.startsWith('data-orivon-electron-')))

/** What the page draws over `tag`: of each element found on top, the largest box round it that is not round `tag` too. */
function coversOf (tag: Element, box: Box): Box[] {
  const document = tag.ownerDocument
  if (typeof document.elementsFromPoint !== 'function') return []
  const found = new Map<Element, Box>()
  for (const across of SAMPLES) {
    for (const down of SAMPLES) {
      let top = topAt(document, box.x + box.width * across, box.y + box.height * down)
      if (top === undefined || top === tag || tag.contains(top) || top.contains(tag)) continue
      let own = boxOf(top)
      for (let next = around(top); next !== null && !next.contains(tag); next = around(next)) {
        const wider = boxOf(next)
        if (!holds(wider, own)) break
        top = next
        own = wider
      }
      found.set(top, own)
    }
  }
  return [...found.values()]
}

export function tagBox (tag: Element, view: View): TagBox {
  const box = boxOf(tag)
  const style = view.getComputedStyle(tag)
  const shown = tag.isConnected && box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse'
  if (!shown) return { ...box, shown, opacity: 1, through: true, visible: box, covers: [] }
  let visible: Box = box
  let opacity = 1
  let own = style
  for (let element: Element | null = tag; element !== null; element = around(element)) {
    if (element !== tag) {
      own = view.getComputedStyle(element)
      const root = element === tag.ownerDocument.documentElement || element === tag.ownerDocument.body
      if (!root && `${own.overflowX}${own.overflowY}`.replace(/visible/g, '') !== '') {
        const at = boxOf(element)
        visible = meet(visible, { x: at.x + element.clientLeft, y: at.y + element.clientTop, width: element.clientWidth, height: element.clientHeight })
      }
    }
    const faded = Number.parseFloat(own.opacity)
    if (faded >= 0 && faded < 1) opacity *= faded
    if (own.position === 'fixed') break
  }
  return { ...box, shown, opacity, through: style.pointerEvents === 'none', visible, covers: coversOf(tag, visible) }
}

/** How much larger the tab draws the page of `view` than it is laid out: its frame's zoom. */
export function pageScale (view: View): number {
  try { return view.frameElement == null ? 1 : frameZoom(view.frameElement) } catch { return 1 }
}

/** `box` of a page that lies at `at` in the tab and is drawn `scale` times as large. */
export const inTab = (box: Box, at: { readonly x: number, readonly y: number }, scale: number): Box =>
  ({ x: at.x + box.x * scale, y: at.y + box.y * scale, width: box.width * scale, height: box.height * scale })

/** What of `box` is outside `cut`: at most four boxes, none over another. */
function outside (box: Box, cut: Box): Box[] {
  const both = meet(box, cut)
  if (both.width === 0 || both.height === 0) return [box]
  const right = both.x + both.width
  const bottom = both.y + both.height
  return [
    { ...box, height: both.y - box.y },
    { ...box, y: bottom, height: box.y + box.height - bottom },
    { x: box.x, y: both.y, width: both.x - box.x, height: both.height },
    { x: right, y: both.y, width: box.x + box.width - right, height: both.height }
  ].filter(({ width, height }) => width > 0 && height > 0)
}

/** The `clip-path` that leaves of `whole` what is in `visible` and in none of `covers`; `undefined` where that is all of it. */
export function clipPath (whole: Box, visible: Box, covers: readonly Box[], zoom: number): string | undefined {
  // Two covers may overlap, and a path counts a patch cut out twice as put back: the holes are parted first.
  const holes: Box[] = []
  for (const cover of covers) {
    let parts = [meet(cover, visible)].filter(({ width, height }) => width > 0 && height > 0)
    for (const hole of holes) parts = parts.flatMap((part) => outside(part, hole))
    holes.push(...parts)
  }
  if (holes.length === 0 && holds(visible, whole)) return undefined
  const at = (value: number): string => String(Math.round(value / zoom * 100) / 100)
  const draw = ({ x, y, width, height }: Box): string => `M${at(x - whole.x)} ${at(y - whole.y)}h${at(width)}v${at(height)}h${at(-width)}z`
  return `path(evenodd, "${draw(visible)}${holes.map(draw).join('')}")`
}
