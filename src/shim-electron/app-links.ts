// The part of Electron's `app` that is about links: which program opens a scheme (`setAsDefaultProtocolClient`) and
// the `open-url` event. In Orivon "which program" is "which app", and it is the person's choice: `orivon.app` asks them
// (`requestSchemeHandler`) and delivers what they sent here (`onOpenUrl`). Operating-system registration, so that a
// link clicked in another program opens an app, stays unbuilt (ADR-0072). `app.ts` holds the emitter the event is
// emitted on; this file decides when the page listens and what the three scheme members answer.

import type { Orivon } from '../contracts/capability-api.js'
import type { RealmGlobal } from './seams.js'

export interface ElectronAppLinks {
  /**
   * Electron answers whether the system accepted the registration, at once. Here the person decides, later, so this
   * answers `true` only when the app already is the default and otherwise `false` while it asks them; once they
   * agree, `isDefaultProtocolClient` reads `true`. It asks only after `ready`, only for a scheme the manifest lists
   * in `protocols`, and only while the page has a click or key press behind it: a call before `ready`, or with none
   * behind it, is asked at the next click or key press, once for each scheme.
   */
  setAsDefaultProtocolClient(protocol: string, path?: string, args?: readonly string[]): boolean
  /** Always `false`: an app cannot take itself back out. The person does that in Settings, under Web3sites. */
  removeAsDefaultProtocolClient(protocol: string, path?: string, args?: readonly string[]): boolean
  /** As of `load()` and this app's own requests since (`false` before `load()`); a change the person makes in Settings is read the next time the app starts. */
  isDefaultProtocolClient(protocol: string, path?: string, args?: readonly string[]): boolean
}

export interface LinkDeps {
  readonly orivon: Pick<Orivon, 'app'>
  /** The schemes the manifest lists in `protocols`; empty until `load()` has fetched it. */
  readonly declared: () => readonly string[]
  /** The schemes this app is the default for: what `load()` read, to which the links add each one the person agrees to. */
  readonly defaults: Set<string>
  readonly isReady: () => boolean
  /** The page's realm, where a click or key press is heard. */
  readonly global: RealmGlobal
}

/** Read by `load()`: the schemes this app already is the default for. */
export async function currentDefaults (orivon: Pick<Orivon, 'app'>, schemes: readonly string[]): Promise<Set<string>> {
  const held = new Set<string>()
  await Promise.all(schemes.map(async (scheme) => {
    try {
      if (await orivon.app.isSchemeHandler(scheme)) held.add(scheme)
    } catch {
      // Not a default as far as the app can tell.
    }
  }))
  return held
}

export function createAppLinks (deps: LinkDeps): ElectronAppLinks & { ready (): void } {
  /** Schemes asked for when the browser could not ask the person. */
  const kept = new Set<string>()
  const view = deps.global as unknown as { addEventListener?: (type: string, listener: () => void, capture: boolean) => void, removeEventListener?: (type: string, listener: () => void, capture: boolean) => void }
  const clicked = (): boolean => deps.global.navigator?.userActivation?.isActive !== false
  const ask = (scheme: string): void => {
    void deps.orivon.app.requestSchemeHandler(scheme).then((agreed) => { if (agreed) deps.defaults.add(scheme) }).catch(() => {})
  }
  let listening = false
  const gesture = (): void => {
    view.removeEventListener?.('pointerup', gesture, true)
    view.removeEventListener?.('keydown', gesture, true)
    listening = false
    for (const scheme of kept) if (!deps.defaults.has(scheme) && deps.declared().includes(scheme)) ask(scheme)
    kept.clear()
  }
  const keep = (scheme: string): void => {
    kept.add(scheme)
    if (listening || view.addEventListener === undefined) return
    listening = true
    view.addEventListener('pointerup', gesture, true)
    view.addEventListener('keydown', gesture, true)
  }
  return {
    ready: () => { for (const scheme of kept) if (deps.declared().includes(scheme)) keep(scheme) },
    setAsDefaultProtocolClient: (protocol) => {
      const scheme = String(protocol).toLowerCase()
      if (deps.defaults.has(scheme)) return true
      if (!deps.isReady()) {
        kept.add(scheme)
        return false
      }
      if (!deps.declared().includes(scheme)) return false
      if (clicked()) ask(scheme)
      else keep(scheme)
      return false
    },
    removeAsDefaultProtocolClient: () => false,
    isDefaultProtocolClient: (protocol) => deps.defaults.has(String(protocol).toLowerCase())
  }
}

export interface OpenUrlFeed {
  /** Called after every change to the listeners: subscribes to `onOpenUrl` while `wanted()` holds, and only then. */
  sync (): void
}

/**
 * The page hears links, and any held for it arrive, only while the app has an `open-url` listener: `onOpenUrl`
 * hands its waiting links to the first listener that registers, so subscribing with none would lose them. Each link
 * goes to `hear`. `onOpenUrl` may hand a waiting link over while it is being called; a `once` listener that took it
 * leaves nothing listening, and the subscription is ended as soon as `onOpenUrl` returns.
 */
export function feedOpenUrl (orivon: Pick<Orivon, 'app'>, wanted: () => boolean, hear: (url: string) => void): OpenUrlFeed {
  let stop: (() => void) | undefined
  let busy = false
  return {
    sync: () => {
      if (busy) return
      busy = true
      try {
        if (wanted() && stop === undefined) stop = orivon.app.onOpenUrl(hear)
        if (!wanted() && stop !== undefined) {
          stop()
          stop = undefined
        }
      } finally {
        busy = false
      }
    }
  }
}
