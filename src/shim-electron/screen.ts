// `screen`: one display, the one the tab is on, read off the page's own `screen` at each call, until the person allows
// the site to manage windows: then every display, from `getScreenDetails()`, asked at the first call that follows a
// click. `display-added` and `display-removed` fire only from then; `display-metrics-changed` fires when the size, the
// scale or the rotation of the tab's display changes. `getCursorScreenPoint` answers where the pointer last moved over the page: a page hears of the pointer
// only there. The point conversions multiply or divide by the scale, and the rectangle ones, which Electron has on
// Windows only, read `undefined`. Any other member throws by name when called.

import { EventEmitter } from './emitter.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { clicked, permission } from './web-ask.js'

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
  dipToScreenPoint: (point: Point) => Point
  screenToDipPoint: (point: Point) => Point
  readonly dipToScreenRect: undefined
  readonly screenToDipRect: undefined
}

/** One screen of `getScreenDetails()`. */
export interface DetailedScreen {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly availLeft: number
  readonly availTop: number
  readonly availWidth: number
  readonly availHeight: number
  readonly devicePixelRatio: number
  readonly colorDepth: number
  readonly label: string
  readonly isPrimary: boolean
  readonly isInternal: boolean
  readonly orientation?: { readonly angle?: number }
}

interface ScreenDetails {
  readonly screens: readonly DetailedScreen[]
  readonly currentScreen: DetailedScreen
  addEventListener: (type: string, listener: () => void) => void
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
    readonly orientation?: { readonly angle?: number, readonly addEventListener?: (type: string, listener: () => void) => void }
  }
  readonly devicePixelRatio?: number
  readonly navigator?: object
  readonly getScreenDetails?: () => Promise<unknown>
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

  const made = (id: number, label: string, at: Point, own: NonNullable<ScreenRealm['screen']>, work: Point, ratio: number | undefined, internal: boolean): Display => {
    const size = { width: whole(own.width), height: whole(own.height) }
    const workAreaSize = { width: whole(own.availWidth), height: whole(own.availHeight) }
    const colorDepth = whole(own.colorDepth)
    return {
      id,
      label,
      bounds: { ...at, ...size },
      size,
      workArea: { ...work, ...workAreaSize },
      workAreaSize,
      scaleFactor: typeof ratio === 'number' && ratio > 0 ? ratio : 1,
      rotation: whole(own.orientation?.angle),
      colorDepth,
      depthPerComponent: Math.floor(colorDepth / 3),
      colorSpace: '',
      displayFrequency: 0,
      internal,
      monochrome: false,
      detected: true,
      touchSupport: 'unknown',
      accelerometerSupport: 'unknown'
    }
  }

  let details: ScreenDetails | undefined
  /** A display keeps its number while its name and place do; the first numbered is the tab's, as before the answer. */
  const ids = new Map<string, number>()
  const detailed = (one: DetailedScreen): Display => {
    const key = `${one.label} ${one.left},${one.top} ${one.width}x${one.height}`
    let id = ids.get(key)
    if (id === undefined) ids.set(key, id = ids.size + 1)
    return made(id, one.label, { x: whole(one.left), y: whole(one.top) }, one, { x: whole(one.availLeft), y: whole(one.availTop) }, one.devicePixelRatio, one.isInternal)
  }

  const display = (): Display => {
    if (details !== undefined) return detailed(details.currentScreen)
    const own = realm.screen ?? {}
    return made(1, '', { x: 0, y: 0 }, own, { x: whole(own.availLeft), y: whole(own.availTop) }, realm.devicePixelRatio, false)
  }

  const scaled = (point: Point, by: number): Point => ({ x: whole(point.x * by), y: whole(point.y * by) })

  const emitter = new EventEmitter()

  const watch = (found: ScreenDetails): void => {
    details = found
    display()
    let known = new Map(found.screens.map((one) => detailed(one)).map((one) => [one.id, one]))
    found.addEventListener('screenschange', () => {
      const next = new Map(found.screens.map((one) => detailed(one)).map((one) => [one.id, one]))
      for (const [id, one] of next) if (!known.has(id)) emitter.emit('display-added', { preventDefault: () => {} }, one)
      for (const [id, one] of known) if (!next.has(id)) emitter.emit('display-removed', { preventDefault: () => {} }, one)
      known = next
    })
  }

  let looked = false
  let asked = false
  const load = (): void => { realm.getScreenDetails?.().then((found) => { if (details === undefined) watch(found as ScreenDetails) }, () => {}) }
  /** Every display the page may know of, the person asked for them where this call follows a click. */
  const all = (): Display[] => {
    if (realm.getScreenDetails !== undefined && details === undefined) {
      if (!asked && clicked(realm)) {
        asked = true
        load()
      } else if (!looked) {
        looked = true
        void permission(realm, 'window-management').then((status) => { if (status?.state === 'granted') load() })
      }
    }
    return details === undefined ? [display()] : details.screens.map(detailed)
  }
  const primary = (): Display => {
    const displays = all()
    const found = details?.screens.find((one) => one.isPrimary)
    return found === undefined ? displays[0]! : detailed(found)
  }
  /** How far `point` lies outside `bounds`. */
  const away = (bounds: Rectangle, point: Point): number =>
    Math.hypot(Math.max(bounds.x - point.x, 0, point.x - bounds.x - bounds.width), Math.max(bounds.y - point.y, 0, point.y - bounds.y - bounds.height))
  const nearest = (point?: Point): Display => {
    if (point === undefined) return primary()
    return all().reduce((best, one) => away(one.bounds, point) < away(best.bounds, point) ? one : best)
  }
  const shared = (a: Rectangle, b: Rectangle): number =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  const matching = (rect?: Rectangle): Display => {
    if (rect === undefined) return primary()
    const best = all().reduce((held, one) => shared(one.bounds, rect) > shared(held.bounds, rect) ? one : held)
    return shared(best.bounds, rect) > 0 ? best : nearest({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
  }

  /** What `display-metrics-changed` names, each with what it is read from. */
  const metrics = (of: Display): Record<string, string> => ({
    bounds: JSON.stringify(of.bounds), workArea: JSON.stringify(of.workArea), scaleFactor: String(of.scaleFactor), rotation: String(of.rotation)
  })
  let watching = false
  emitter.on('newListener', (event: unknown) => {
    if (event !== 'display-metrics-changed' || watching) return
    watching = true
    let last = metrics(display())
    const look = (): void => {
      const now = display()
      const next = metrics(now)
      const changed = Object.keys(next).filter((name) => next[name] !== last[name])
      last = next
      if (changed.length > 0) emitter.emit('display-metrics-changed', { preventDefault: () => {} }, now, changed)
    }
    // A zoom or a move to a display of another scale resizes the page too.
    realm.addEventListener?.('resize', look)
    realm.screen?.orientation?.addEventListener?.('change', look)
  })

  const known = Object.assign(emitter, {
    dipToScreenPoint: (point: Point): Point => scaled(point, display().scaleFactor),
    screenToDipPoint: (point: Point): Point => scaled(point, 1 / display().scaleFactor),
    dipToScreenRect: undefined,
    screenToDipRect: undefined,
    getPrimaryDisplay: primary,
    getAllDisplays: all,
    getDisplayMatching: matching,
    getDisplayNearestPoint: nearest,
    getCursorScreenPoint: (): Point => ({ ...pointer })
  })
  return refusingProxy(known, (member) => notConsidered(`screen.${member}`), REFUSED_MEMBERS.screen ?? [])
}
