// How a frame that holds a window's page lies in the tab: the first window's covers the tab, a later window's is laid
// out at its size and never painted. The zoom of a page in a frame is exact, as Electron's: the frame is laid out at
// its size divided by the factor and drawn scaled by it, so the page's `innerWidth`, `vh` and media queries follow.
// The factor is kept on the element, which the page in it reaches as `frameElement`.

export const FRAME_SIZE_ATTRIBUTE = 'data-orivon-electron-size'
export const SIZE_ATTRIBUTE_NAME = FRAME_SIZE_ATTRIBUTE
/** Where a painted window's page stands (`window-stack.ts`): `x,y,width,height,z,opacity,clickThrough`. */
export const PLACE_ATTRIBUTE = 'data-orivon-electron-place'
/** The height a menu bar takes off the top of the first window's page (`menu-host.ts`). */
export const TOP_ATTRIBUTE = 'data-orivon-electron-top'
const ZOOM_ATTRIBUTE = 'data-orivon-electron-zoom'
const COLOR_ATTRIBUTE = 'data-orivon-electron-color'

/** Under the views of the app (`view-frame.ts`), over everything of the tab's own page. */
const LAYER = '2147482999'

export function frameZoom (element: Element): number {
  return Number(element.getAttribute(ZOOM_ATTRIBUTE) ?? 1) || 1
}

/** Writes the element's style from what it keeps, every declaration important so no rule of a page moves it. */
export function layFrame (element: HTMLElement): void {
  const size = element.getAttribute(FRAME_SIZE_ATTRIBUTE) ?? 'full'
  const zoom = frameZoom(element)
  const full = size === 'full'
  const top = Number(element.getAttribute(TOP_ATTRIBUTE) ?? 0) || 0
  const placed = element.getAttribute(PLACE_ATTRIBUTE)?.split(',').map(Number)
  const [width = 800, height = 600] = full ? [] : size.split('x').map(Number)
  const declarations: Record<string, string> = {
    all: 'initial',
    display: element.nodeName === 'WEBVIEW' ? 'flex' : 'block',
    position: 'fixed',
    left: '0',
    top: full ? `${String(top)}px` : '0',
    width: full ? `${String(100 / zoom)}%` : `${String(width / zoom)}px`,
    height: full ? (top === 0 ? `${String(100 / zoom)}%` : `calc((100% - ${String(top)}px) / ${String(zoom)})`) : `${String(height / zoom)}px`,
    border: '0',
    ...(zoom === 1 ? {} : { transform: `scale(${String(zoom)})`, 'transform-origin': '0 0' }),
    ...(full ? { 'z-index': LAYER } : { visibility: 'hidden', 'pointer-events': 'none' })
  }
  if (!full && placed !== undefined) {
    const [x = 0, y = 0, w = 0, h = 0, z = 0, opacity = 1, through = 0] = placed
    Object.assign(declarations, {
      left: `${String(x)}px`,
      top: `${String(y)}px`,
      width: `${String(w / zoom)}px`,
      height: `${String(h / zoom)}px`,
      'z-index': String(z),
      opacity: String(opacity),
      visibility: 'visible',
      'pointer-events': through === 1 ? 'none' : 'auto'
    })
  }
  const color = element.getAttribute(COLOR_ATTRIBUTE)
  if (color !== null) declarations['background-color'] = color
  element.style.cssText = Object.entries(declarations).map(([name, value]) => `${name}: ${value} !important;`).join(' ')
}

export function zoomFrame (element: HTMLElement, factor: number): void {
  element.setAttribute(ZOOM_ATTRIBUTE, String(factor))
  layFrame(element)
}

export function paintFrame (element: HTMLElement, color: string): void {
  element.setAttribute(COLOR_ATTRIBUTE, color)
  layFrame(element)
}
