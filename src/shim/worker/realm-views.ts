// What a realm (a page, a thread, a forked child) is told of the others by the one that starts it: which of them were
// there at a known moment. A realm sees only the Web Locks of its own lock manager, and the pages of a site and its
// children have one each, so a child judges a page's realm by what the page it came from had seen, and the other way
// round by what the page's helper sees (sqlite/realm-presence.ts, fs/sync-agent-worker.js).
//
// Kept on `globalThis`: the runtime that is told and the app's bundle that asks hold a copy of this module each.

import { originHub } from '../origin-channel.js'
import { startedNow, tellStarted } from './computer-start.js'

export interface RealmView {
  /** The lock manager the view was read from. */
  readonly manager: string
  /** The realm that read it, and its birth number (sqlite/realm-presence.ts). */
  readonly by: string
  readonly born: number
  /** The realms that were there. */
  readonly held: readonly string[]
  /** The pages whose synchronous helper ran, listed after `held` was; left out where nobody could be asked. */
  readonly helpers?: readonly string[]
}

export interface RealmsKnown {
  /** Whether this realm runs in the site's child host, or is a thread of one that does. */
  readonly hosted?: boolean
  /** The realm that started this one, where it has a name. */
  readonly starter?: string
  /** The forked child this realm belongs to, which carries its channels to the page (../origin-channel.ts). */
  readonly carrier?: string
  /** When the computer is taken to have started (computer-start.ts). */
  readonly started?: number
  readonly views: readonly RealmView[]
}

const KEY = Symbol.for('orivon.shim.realms')
const TOKEN = Symbol.for('orivon.shim.realm-token')
const holder = globalThis as unknown as Record<symbol, unknown>

export const realmsKnown = (): RealmsKnown => (holder[KEY] as RealmsKnown | undefined) ?? { views: [] }

export function setRealmsKnown (known: RealmsKnown | undefined): void {
  if (known === undefined) return
  tellStarted(known.started)
  holder[KEY] = known
  if (known.carrier !== undefined) originHub().starter = known.carrier
}

/** What the start of another realm carries. */
export function realmsForStart (): { readonly realms: RealmsKnown } {
  const { hosted, views } = realmsKnown()
  // A realm's own list is its first.
  const starter = views[0]?.by
  const { carrier } = originHub()
  return { realms: { views, started: startedNow(), ...(hosted === true ? { hosted } : {}), ...(starter === undefined ? {} : { starter }), ...(carrier === undefined ? {} : { carrier }) } }
}

/** A name of this realm's own, which its synchronous helper carries too. */
export function realmToken (): string {
  return (holder[TOKEN] ??= [...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, '0')).join('')) as string
}
