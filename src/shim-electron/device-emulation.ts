// `webContents.enableDeviceEmulation` and `disableDeviceEmulation` in a page. A page in a frame is laid out at the
// emulated view size and drawn at the emulated scale, so its sizes and width media queries follow; the tab's own page
// cannot be resized, so its root element is held to the view size instead. The screen, the pixel ratio and the
// window's place are what scripts and `matchMedia` of the contents then read. CSS `@media` rules that ask for the
// device's own size or resolution stay the browser's.

export interface Emulation {
  readonly screenPosition?: 'desktop' | 'mobile'
  readonly screenSize?: { readonly width?: number, readonly height?: number }
  readonly viewPosition?: { readonly x?: number, readonly y?: number }
  readonly viewSize?: { readonly width?: number, readonly height?: number }
  readonly deviceScaleFactor?: number
  readonly scale?: number
}

/** The layout width a phone gives a page that names no `viewport`. */
const PHONE_LAYOUT_WIDTH = 980

interface EmulatedPage {
  readonly frameElement?: Element | null
  readonly screen?: object
  readonly document?: Document | undefined
  matchMedia?: (query: string) => unknown
  readonly dispatchEvent?: (event: Event) => boolean
  readonly Event?: typeof Event
}

const positive = (value: unknown): value is number => typeof value === 'number' && value > 0

/**
 * Puts `value` in front of `holder[name]`, and answers what takes it off again. `holder` is the page's window, its
 * screen or its root element: the value is writable and configurable, so the app replaces it as it could before.
 */
function shadow (holder: object, name: string, value: unknown, undo: Array<() => void>): void {
  const before = Object.getOwnPropertyDescriptor(holder, name)
  try {
    // orivon:locked-global -- an emulated metric, writable and configurable as the platform's own is replaceable
    Object.defineProperty(holder, name, { configurable: true, enumerable: true, writable: true, value })
  } catch {
    return
  }
  undo.push(() => {
    if (before === undefined) delete (holder as Record<string, unknown>)[name]
    // orivon:locked-global -- puts back the descriptor that was there
    else Object.defineProperty(holder, name, before)
  })
}

/** `query` with its `device-width`, `device-height` and `resolution` features answered for the emulated device. */
export function emulatedQuery (query: string, device: { width?: number, height?: number, ratio?: number }): string {
  const holds = (yes: boolean): string => yes ? '(min-width: 0px)' : '(max-width: -1px)'
  return query.replace(/\(\s*(min-|max-|)(device-width|device-height|resolution)\s*:\s*([\d.]+)(px|dppx|x|dpi)?\s*\)/gi,
    (whole, bound: string, feature: string, number: string, unit: string | undefined) => {
      const name = feature.toLowerCase()
      const wanted = Number(number) / (unit?.toLowerCase() === 'dpi' ? 96 : 1)
      const actual = name === 'resolution' ? device.ratio : name === 'device-width' ? device.width : device.height
      if (actual === undefined) return whole
      const limit = bound.toLowerCase()
      return holds(limit === 'min-' ? actual >= wanted : limit === 'max-' ? actual <= wanted : actual === wanted)
    })
}

/** Lays `page` out as the device; answers what puts it back. */
export function emulate (page: EmulatedPage, given: Emulation): () => void {
  const undo: Array<() => void> = []
  const mobile = given.screenPosition === 'mobile'
  const screen = given.screenSize
  const hasScreen = positive(screen?.width) && positive(screen?.height)
  const ratio = positive(given.deviceScaleFactor) ? given.deviceScaleFactor : undefined
  let width = positive(given.viewSize?.width) ? given.viewSize.width : mobile && hasScreen ? screen.width : undefined
  let height = positive(given.viewSize?.height) ? given.viewSize.height : mobile && hasScreen ? screen.height : undefined
  let fit = 1
  if (mobile && width !== undefined && height !== undefined && page.document?.querySelector('meta[name="viewport" i]') === null) {
    fit = width / PHONE_LAYOUT_WIDTH
    width = PHONE_LAYOUT_WIDTH
    height = Math.round(height / fit)
  }
  const scale = (positive(given.scale) ? given.scale : 1) * fit
  const frame = page.frameElement as HTMLElement | null | undefined
  if (frame !== null && frame !== undefined) {
    if (width !== undefined || height !== undefined || scale !== 1) {
      const before = frame.style.cssText
      const set = (name: string, value: string): void => { frame.style.setProperty(name, value, 'important') }
      if (width !== undefined) set('width', `${String(width)}px`)
      if (height !== undefined) set('height', `${String(height)}px`)
      if (scale !== 1) {
        set('transform', `scale(${String(scale)})`)
        set('transform-origin', '0 0')
      }
      undo.push(() => { frame.style.cssText = before })
    }
  } else if (width !== undefined && height !== undefined) {
    const root = page.document?.documentElement
    if (root !== undefined) {
      const before = root.style.cssText
      root.style.setProperty('width', `${String(width)}px`, 'important')
      root.style.setProperty('height', `${String(height)}px`, 'important')
      root.style.setProperty('overflow', 'auto', 'important')
      undo.push(() => { root.style.cssText = before })
      shadow(page, 'innerWidth', width, undo)
      shadow(page, 'innerHeight', height, undo)
    }
  }
  if (hasScreen && page.screen !== undefined) {
    for (const [name, value] of [['width', screen.width], ['height', screen.height], ['availWidth', screen.width], ['availHeight', screen.height]] as const) shadow(page.screen, name, value, undo)
  }
  if (ratio !== undefined) shadow(page, 'devicePixelRatio', ratio, undo)
  if (mobile) {
    const x = given.viewPosition?.x ?? 0
    const y = given.viewPosition?.y ?? 0
    shadow(page, 'screenX', x, undo)
    shadow(page, 'screenY', y, undo)
    if (hasScreen) shadow(page, 'outerWidth', screen.width, undo)
  }
  const match = page.matchMedia
  if (match !== undefined && (hasScreen || ratio !== undefined)) {
    const own = Object.getOwnPropertyDescriptor(page, 'matchMedia')
    const device = { ...(hasScreen ? { width: screen.width, height: screen.height } : {}), ...(ratio === undefined ? {} : { ratio }) }
    page.matchMedia = (query: string) => match.call(page, emulatedQuery(String(query), device))
    undo.push(() => {
      if (own === undefined) delete page.matchMedia
      else Object.defineProperty(page, 'matchMedia', own)
    })
  }
  const resized = (): void => { if (page.Event !== undefined) page.dispatchEvent?.(new page.Event('resize')) }
  // A frame that changed size hears `resize` from the browser itself.
  if (frame === null || frame === undefined) resized()
  return () => {
    for (const back of undo.reverse()) back()
    if (frame === null || frame === undefined) resized()
  }
}
