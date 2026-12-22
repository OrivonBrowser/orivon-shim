// Which realms are there, as a realm learns it before its program opens a
// database: one that was killed with a lock is then known to be gone at once,
// where its mark (lock-folder.ts) alone would say so only once it is stale.
//
// Every realm holds a Web Lock of its own name while it lives. A realm is born
// under the lock `orivon-sqlite-birth`: it takes a birth number above that of
// every living realm, holds its lock, and reads which others are held. So of
// two living realms the later has the higher number, and has been there since
// before the earlier's list only if it is in it: one with a lower number that
// the list lacks has ended, whatever a clock did in between. That holds inside
// one lock manager, so a name says which one it is of:
//
// - `h`, the site's child host: the browser runs one for a site at a time, and
//   its lock manager ends with it. A list of this host lacks the last one's
//   realms, which ended with it.
// - otherwise a number kept in IndexedDB, which is divided between sessions and
//   frames as lock managers are.
//
// A realm with neither, or whose start took too long, says no manager, and is
// only ever judged by the age of its mark.

import { askHelperRealms } from '../fs/sync-agent.js'
import { type RealmView, realmToken, realmsKnown, setRealmsKnown } from '../worker/realm-views.js'

/** How long a program may be held for this. */
const BIRTH_MS = 1000
/** How long after a realm ended its last file call may still be on its way. */
export const LAST_CALL_MS = 100
/** How far the two clocks may part before a list another realm read says nothing any more. */
const CLOCK_MS = 100
export const HOSTED = 'h'
const LOCK = 'orivon-sqlite-holder:'

interface Locks {
  request (name: string, callback: (lock: unknown) => unknown): Promise<unknown>
  request (name: string, options: { mode: 'shared', ifAvailable: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>
  query (): Promise<{ readonly held?: ReadonlyArray<{ readonly name?: string }> }>
}

export const webLocks = (): Locks | undefined => (globalThis as unknown as { navigator?: { locks?: Locks } }).navigator?.locks ?? undefined
export const holderLock = (realm: string): string => `${LOCK}${realm}`

/** A realm's name: `<birth number>-<token>-<manager>`. */
interface Name { readonly born: number, readonly token: string, readonly manager: string }
function parsed (realm: string): Name {
  const [born = '', token = '', manager = ''] = realm.split('-')
  return { born: parseInt(born, 36), token, manager }
}

let own: string | undefined
/** What this realm read itself, and when. */
let view: RealmView | undefined
let readAt = 0
let preparing: Promise<void> | undefined
/** How far `Date.now()` was ahead of the clock that never jumps when the lists of others were handed over. */
const ahead = (): number => Date.now() - performance.now()
let aheadAtStart = ahead()

/** This realm's name. Its Web Lock is held until the realm ends. */
export function ownRealm (): string {
  if (own === undefined) {
    own = `0-${realmToken()}-`
    void webLocks()?.request(holderLock(own), async () => await new Promise(() => {}))?.catch(() => {})
  }
  return own
}

async function heldRealms (locks: Locks): Promise<string[]> {
  return ((await locks.query()).held ?? []).flatMap(({ name }) => name?.startsWith(LOCK) === true ? [name.slice(LOCK.length)] : [])
}

/** The number this lock manager's realms share, made by the first of them. */
export async function storedManager (): Promise<string | undefined> {
  const databases = (globalThis as unknown as { indexedDB?: IDBFactory }).indexedDB
  if (databases === undefined || databases === null) return undefined
  return await new Promise((resolve) => {
    const none = (): void => { resolve(undefined) }
    const opening = databases.open('orivon-shim-realms', 1)
    opening.onerror = opening.onblocked = none
    opening.onupgradeneeded = () => { opening.result.createObjectStore('manager') }
    opening.onsuccess = () => {
      const database = opening.result
      try {
        const change = database.transaction('manager', 'readwrite')
        const store = change.objectStore('manager')
        let id: string | undefined
        const reading = store.get('id')
        reading.onsuccess = () => {
          id = reading.result as string | undefined
          if (id === undefined) store.put(id = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join(''), 'id')
        }
        change.oncomplete = () => { database.close(); resolve(id) }
        change.onabort = change.onerror = () => { database.close(); none() }
      } catch {
        database.close()
        none()
      }
    }
  })
}

async function birth (locks: Locks, manager: string, starter: string | undefined): Promise<void> {
  await locks.request('orivon-sqlite-birth', async () => {
    const born = Math.max(Date.now(), ...(await heldRealms(locks)).map((realm) => parsed(realm).born + 1).filter(Number.isFinite))
    const name = `${born.toString(36)}-${realmToken()}-${manager}`
    await new Promise<void>((resolve, reject) => {
      locks.request(holderLock(name), async () => { resolve(); await new Promise(() => {}) }).catch(reject)
    })
    const held = await heldRealms(locks)
    // A program that did not wait has its name already.
    if (own !== undefined) return
    own = name
    // A list that lacks the living realm this thread was started by says nothing of the others: Node's holds a thread's own locks only.
    if (starter !== undefined && parsed(starter).manager === manager && !held.includes(starter)) return
    view = { manager, by: name, born, held }
    readAt = performance.now()
  })
}

/** A page also learns which helpers and which children there are, after it read its own list. */
async function askHelper (): Promise<void> {
  if (view === undefined || (globalThis as { document?: unknown }).document === undefined) return
  const said = await askHelperRealms()
  if (said === undefined) return
  view = { ...view, helpers: said.helpers }
  if (said.view !== undefined) others.push(said.view)
}

const others: RealmView[] = []

function limited (work: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    work.catch(() => {}).finally(() => { clearTimeout(timer); resolve() })
  })
}

/** Learns which realms are there, before the program runs. Never fails, and never holds it for long. */
export function prepareRealm (managerForTests?: string): Promise<void> {
  preparing ??= (async () => {
    const locks = webLocks()
    const known = realmsKnown()
    others.push(...known.views)
    aheadAtStart = ahead()
    if (locks?.query === undefined || own !== undefined) return
    await limited((async () => {
      const manager = managerForTests ?? (known.hosted === true ? HOSTED : await storedManager())
      if (manager !== undefined) await birth(locks, manager, known.starter)
    })(), BIRTH_MS)
    await askHelper().catch(() => {})
    // For the threads and the children this realm starts.
    setRealmsKnown({ ...(known.hosted === true ? { hosted: true } : {}), views: [...(view === undefined ? [] : [view]), ...others] })
  })()
  return preparing
}

/**
 * Whether `realm` had ended when a list was read. `page` asks also that no helper of it is left, which writes what the
 * page had posted after the page itself is gone.
 */
export function hasEnded (realm: string, page: boolean): boolean {
  const { born, token, manager } = parsed(realm)
  if (manager === '' || !Number.isFinite(born)) return false
  // A list of a realm that may have ended itself holds only while no clock was set back.
  const steady = Math.abs(ahead() - aheadAtStart) < CLOCK_MS
  return [...(view === undefined ? [] : [view]), ...(steady ? others : [])].some((each) => each.manager === manager && born < each.born && !each.held.includes(realm) &&
    (!page || each.helpers?.includes(token) === false))
}

/** How long a realm found to have ended is still waited for: its last call may have been on its way when the list was read. */
export const lastCallsLeft = (): number => readAt + LAST_CALL_MS - performance.now()
