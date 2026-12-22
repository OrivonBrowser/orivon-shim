// `screen`: one display, the one the tab is on, read off the page's own `screen` at each call. A page sees no other
// display and is not told when one is added, removed or changed, so the module is an emitter whose events never fire.
// `getCursorScreenPoint` answers where the pointer last moved over the page: a page hears of the pointer only there.
// Any other member throws by name when called.

import { EventEmitter } from './emitter.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface Point { x: number, y: number }
export interface Size { width: number, height: number }
export interface Rectangle extends Point, Size {}

/** Electron's `Display`, with what a page can tell of it. */
export interface Display {
  readonly id: number
  readonly label: string
  /** The whole display, in CSS pixels, with its origin at 0, 0: a page does not know where its display lies among others. */
  readonly bounds: Rectangle
  readonly size: Size
  /** The part of it windows may use. */
  readonly workArea: Rectangle
  readonly workAreaSize: Size
  /** The page's `devicePixelRatio`, which also carries the zoom the person set for the tab. */
  readonly scaleFactor: number
  readonly rotation: number
  readonly colorDepth: number
  readonly depthPerComponent: number
  readonly colorSpace: string
  readonly displayFrequency: number
  readonly internal: boolean
  readonly monochrome: boolean
  readonly detected: boolean
  readonly touchSupport: 'available' | 'unavailable' | 'unknown'
  readonly accelerometerSupport: 'available' | 'unavailable' | 'unknown'
}

export interface ElectronScreen extends EventEmitter {
  getPrimaryDisplay: () => Display
  getAllDisplays: () => Display[]
  getDisplayMatching: (rect?: Rectangle) => Display
  getDisplayNearestPoint: (point?: Point) => Display
  getCursorScreenPoint: () => Point
}

/** The realm, as much of it as is read: a window's `screen`, its pixel ratio and its pointer events. */
export interface ScreenRealm {
  readonly screen?: {
    readonly width?: number
    readonly height?: number
    readonly availWidth?: number
    readonly availHeight?: number
    readonly availLeft?: number
    readonly availTop?: number
    readonly colorDepth?: number
    readonly orientation?: { readonly angle?: number }
  }
  readonly devicePixelRatio?: number
  readonly addEventListener?: (type: string, listener: (event: { screenX: number, screenY: number }) => void, options?: { passive: boolean, capture: boolean }) => void
}

const whole = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0

export function createScreen (realm: ScreenRealm): ElectronScreen {
  const pointer: Point = { x: 0, y: 0 }
  // At the capture phase, so a listener of the page that stops the event does not hide the pointer.
  realm.addEventListener?.('mousemove', (event) => {
    pointer.x = whole(event.screenX)
    pointer.y = whole(event.screenY)
  }, { passive: true, capture: true })

  const display = (): Display => {
    const own = realm.screen ?? {}
    const size = { width: whole(own.width), height: whole(own.height) }
    const workAreaSize = { width: whole(own.availWidth), height: whole(own.availHeight) }
    const ratio = realm.devicePixelRatio
    const colorDepth = whole(own.colorDepth)
    return {
      id: 1,
      label: '',
      bounds: { x: 0, y: 0, ...size },
      size,
      workArea: { x: whole(own.availLeft), y: whole(own.availTop), ...workAreaSize },
      workAreaSize,
      scaleFactor: typeof ratio === 'number' && ratio > 0 ? ratio : 1,
      rotation: whole(own.orientation?.angle),
      colorDepth,
      depthPerComponent: Math.floor(colorDepth / 3),
      colorSpace: '',
      displayFrequency: 0,
      internal: false,
      monochrome: false,
      detected: true,
      touchSupport: 'unknown',
      accelerometerSupport: 'unknown'
    }
  }

  const known = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: display,
    getAllDisplays: (): Display[] => [display()],
    getDisplayMatching: (_rect?: Rectangle): Display => display(),
    getDisplayNearestPoint: (_point?: Point): Display => display(),
    getCursorScreenPoint: (): Point => ({ ...pointer })
  })
  return refusingProxy(known, (member) => notConsidered(`screen.${member}`), REFUSED_MEMBERS.screen ?? [])
}
