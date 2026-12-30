// What holds a page's program until the helper for synchronous calls past the channel's cap (sync-agent.ts) can
// answer, which needs a turn of the event loop that a program's first lines do not give. The plugin puts it before an
// entry whose code names a call that needs the helper (bundler/sync-agent.ts), so no program imports anything for it.
// It imports nothing of the shim: in a built Electron app the helper's code is the shared runtime's.

/** `always`: the program names a call that cannot work without the helper. `large`: one that needs it for a file over 2 MiB. */
export type Need = 'always' | 'large' | 'none'

/** The empty file that says this site holds a file over the page's cap (sync-agent.ts, `noteLarge`). */
const LARGE_MARK = '.orivon-shim-sync/large'
const SLOT = Symbol.for('orivon.shim.sync-ready')
/** The held program, which the Electron boot awaits before it calls the app ready. */
const HELD = Symbol.for('orivon.shim.sync-held')
const NAMES = Symbol.for('orivon.shim.sync-names')
/** The wait for the spare thread of a program that waits on its threads (worker/spare-slot.ts). */
const SPARE = Symbol.for('orivon.shim.spare-ready')

type Listening = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>
interface Realm {
  [key: symbol]: unknown
  document?: Listening
  window?: Listening & { onload?: unknown }
  orivon?: Record<symbol, { fs?: { stat (path: string): unknown } } | undefined>
  __orivonElectron?: unknown
}

const realm = globalThis as unknown as Realm

function marked (): boolean {
  try {
    const fs = realm.orivon?.[Symbol.for('orivon.synchronous')]?.fs
    fs?.stat(LARGE_MARK)
    return fs !== undefined
  } catch {
    return false
  }
}

/** The wait, or undefined where the program runs at once: a Worker, no large file yet, or nothing in the bundle to wait for. */
function waiting (need: Need, spare: boolean): Promise<unknown> | undefined {
  if (need !== 'none') realm[NAMES] = true
  if (realm.document === undefined) return undefined
  const slot = (name: symbol): Promise<unknown> | undefined => (realm[name] as (() => Promise<unknown> | undefined) | undefined)?.()
  const helper = need === 'none' || (need === 'large' && !marked()) ? undefined : slot(SLOT)
  const thread = spare ? slot(SPARE) : undefined
  if (helper === undefined || thread === undefined) return helper ?? thread
  return Promise.all([helper, thread])
}

/**
 * A held program adds its listeners after `DOMContentLoaded` and `load` have passed, which unheld it would have heard.
 * Notes which fire from now on; the answer, called as the program starts, has a listener it then adds for one of those
 * called after all, and returns what undoes that.
 */
function watchLate (): () => () => void {
  const { document, window } = realm
  if (document === undefined || window === undefined) return () => () => {}
  const fired = new Map<string, Event>()
  const note = (event: Event): void => { fired.set(event.type, event) }
  document.addEventListener('DOMContentLoaded', note, { once: true })
  window.addEventListener('load', note, { once: true })
  const onload = window.onload
  return () => {
    const call = (target: unknown, listener: unknown, event: Event): void => {
      queueMicrotask(() => {
        if (typeof listener === 'function') listener.call(target, event)
        else (listener as EventListenerObject | null)?.handleEvent(event)
      })
    }
    const targets: Array<[Listening, string[]]> = [[document, ['DOMContentLoaded']], [window, ['DOMContentLoaded', 'load']]]
    const undo = targets.map(([target, types]) => {
      const own = Object.getOwnPropertyDescriptor(target, 'addEventListener')
      const add = target.addEventListener
      target.addEventListener = function (this: unknown, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
        const event = types.includes(type) ? fired.get(type) : undefined
        if (event === undefined) add.call(target, type, listener, options)
        else call(target, listener, event)
      }
      return () => {
        if (own === undefined) delete (target as Partial<Listening>).addEventListener
        else target.addEventListener = add
      }
    })
    return () => {
      for (const restore of undo) restore()
      const load = fired.get('load')
      if (load !== undefined && window.onload !== onload) call(window, window.onload, load)
    }
  }
}

/** For an ES module entry: what to call once the program has run, or a promise of it where the program waits. */
export function begin (need: Need, spare = false): (() => void) | Promise<() => void> {
  const wait = waiting(need, spare)
  if (wait === undefined) return () => {}
  const start = watchLate()
  return wait.then(start)
}

/**
 * For an entry that another bundler loads with `import()` (bundler/vite.js): `load` is called once the helper can be asked
 * and `also` has settled. Loading takes a turn even where nothing is waited for, so what fires meanwhile is heard late.
 */
export async function holdModule (load: () => Promise<unknown>, need: Need, spare = false, also?: () => Promise<unknown>): Promise<unknown> {
  const wait = waiting(need, spare)
  const start = watchLate()
  await Promise.all([wait, also?.()])
  const end = start()
  try {
    return await load()
  } finally {
    end()
  }
}

/**
 * For a classic script, which cannot await: runs `run` now, or once the helper can be asked and `also` has settled.
 * The held program is left where a Worker's runtime awaits it (worker/runtime-thread.ts, runtime-fork.ts).
 */
export function hold (run: () => unknown, need: Need, spare = false, also?: () => Promise<unknown>): unknown {
  const first = waiting(need, spare)
  // What else the program needs before its first line, in a page or a Worker, such as the SQLite engine.
  const wait = also === undefined ? first : Promise.all([first, also()])
  if (wait === undefined) return run()
  const start = watchLate()
  const held = wait.then(() => {
    const end = start()
    try {
      return run()
    } finally {
      end()
    }
  })
  realm[HELD] = held
  held.catch((error: unknown) => {
    // Under the Electron boot the promise is awaited there, which shows the error.
    if (realm.__orivonElectron === undefined) setTimeout(() => { throw error }, 0)
  })
  return undefined
}
