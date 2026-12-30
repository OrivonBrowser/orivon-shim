// The moment the computer is taken to have started, in ms since the epoch: what a program's steady clocks, `/proc/uptime` and
// `sysinfo` count from, one number for every program of the site that runs at once. It is a second before the first page of this
// visit that ran one, and lasts until the last of its pages is gone. Each page holds a Web Lock whose name says the number, for as
// long as it lives, and a page that has none yet takes the number of one that does. A child or a thread is told by who starts it,
// since a child host's locks are not the page's.
//
// Kept on `globalThis`: the runtime that is told and the app's bundle that asks hold a copy of this module each.

const KEY = Symbol.for('orivon.shim.computer-start')
const LOCK = 'orivon.wasix.started'
/** What has run before the first program did: an uptime is never 0. */
const BEFORE_MS = 1000
/** How long a start waits for a browser that does not answer. */
const ANSWER_MS = 1000

interface Known { started?: number, asking?: Promise<number> }
const holder = globalThis as unknown as Record<symbol, Known | undefined>
const known = (): Known => (holder[KEY] ??= {})

type Locks = Pick<LockManager, 'request' | 'query'>
const own = (): Locks | undefined => (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks ?? undefined

/** What this realm was told by the one that started it. */
export function tellStarted (started: number | undefined): void { if (started !== undefined) known().started ??= started }

/** The number for a realm that is started now: this one's, which it keeps from here on. */
export const startedNow = (): number => (known().started ??= performance.timeOrigin - BEFORE_MS)

async function ask (locks: Locks): Promise<number> {
  return await locks.request(LOCK, async () => {
    const { held = [] } = await locks.query()
    const theirs = held.map(({ name = '' }) => name.startsWith(`${LOCK}:`) ? Number(name.slice(LOCK.length + 1)) : NaN).filter(Number.isFinite)
    if (theirs.length > 0) tellStarted(Math.min(...theirs))
    const started = startedNow()
    await new Promise<void>((resolve, reject) => {
      locks.request(`${LOCK}:${String(started)}`, { mode: 'shared' }, async () => { resolve(); await new Promise(() => {}) }).catch(reject)
    })
    return started
  })
}

/** The computer's start, asked of the site's other pages the first time. */
export function computerStarted (locks: Locks | undefined = own()): Promise<number> {
  const state = known()
  return state.asking ??= (async () => {
    // One that was told holds nothing: it ends with the page that told it, or before.
    if (state.started !== undefined || locks?.query === undefined) return startedNow()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, ANSWER_MS) })
    await Promise.race([ask(locks).catch(() => {}), late])
    clearTimeout(timer)
    return startedNow()
  })()
}
