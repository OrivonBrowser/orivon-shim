// What the tab shows about the app: a count on its icon, how far a piece of work is, and the developer tools. The count
// is the web's badge; the other two are `orivon.app`'s, which a browser that does not offer them leaves `undefined`,
// and then nothing is done, as in a tab that has none of the three.

import { clicked, type AskRealm } from './web-ask.js'
import type { Orivon } from '../contracts/capability-api.js'

export interface MarksRealm extends AskRealm {
  readonly orivon?: unknown
}

const appOf = (realm: MarksRealm): Partial<Orivon['app']> | undefined => (realm.orivon as { app?: Partial<Orivon['app']> } | undefined)?.app

/** `count` as a badge takes one: a whole number, 0 for none. Anything else than a number throws, as in Electron. */
export function badgeCountOf (count: unknown): number {
  if (count === undefined) return 0
  if (typeof count !== 'number') throw new TypeError(`Error processing argument at index 0, conversion failure from ${String(count)}`)
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
}

/**
 * Puts `count` on the tab's badge, and takes it away for 0; `false` where the browser shows no badge for an app. A
 * browser with `orivon.app.setProgress` is one that draws the badge too: a tab elsewhere takes the call and shows nothing.
 */
export function setBadge (realm: MarksRealm, count: number): boolean {
  const navigator = realm.navigator as { setAppBadge?: (count: number) => Promise<void>, clearAppBadge?: () => Promise<void> } | undefined
  if (typeof appOf(realm)?.setProgress !== 'function' || typeof navigator?.setAppBadge !== 'function') return false
  const done = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge?.()
  done?.catch(() => { /* Refused: nothing is shown. */ })
  return true
}

/** Electron's `setProgressBar` in `orivon.app.setProgress`'s values: below 0 removes it, above 1 is work of unknown length. */
export function setProgressBar (realm: MarksRealm, progress: unknown, options?: { mode?: unknown }): void {
  if (typeof progress !== 'number') throw new TypeError(`Error processing argument at index 0, conversion failure from ${String(progress)}`)
  const app = appOf(realm)
  const mode = options?.mode
  const value = Number.isNaN(progress) || progress < 0 || mode === 'none'
    ? null
    : progress > 1 || mode === 'indeterminate' ? 'busy' : progress
  app?.setProgress?.(value)?.catch(() => { /* Refused: nothing is shown. */ })
}

const said = new WeakMap<object, Set<string>>()

/** `message` once for each page. */
function say (realm: MarksRealm, message: string): void {
  let lines = said.get(realm)
  if (lines === undefined) said.set(realm, lines = new Set())
  if (lines.has(message)) return
  lines.add(message)
  console.warn(message)
}

/** Opens the browser's developer tools for this tab, where a click or a key press is being handled. */
export function openDevTools (realm: MarksRealm, member: string): void {
  const app = appOf(realm)
  if (typeof app?.openDevTools !== 'function') {
    say(realm, `webContents.${member}: this browser does not let an app open the developer tools; the person opens them with F12.`)
    return
  }
  const refused = `webContents.${member}: the developer tools were not opened: the browser opens them only just after a click or a key press, and not where they are turned off.`
  if (!clicked(realm)) { say(realm, refused); return }
  app.openDevTools().then((opened) => { if (!opened) say(realm, refused) }, () => { say(realm, refused) })
}

export function cannotSeeDevTools (realm: MarksRealm, member: string): void {
  say(realm, `webContents.${member}: an app cannot close or see the browser's developer tools.`)
}
