// The host document's half of a component: owns the Worker the component runs in, queues calls so one is in flight at a time,
// stops a Worker whose call outlives its deadline, tells the component what the browser retired (forget and clear), answers the component's own calls of the browser, and, for a component that
// holds the network, its sockets. See README.md's Design notes for why a second entry is never allowed and what a stopped Worker costs.

import type { OrivonUse } from '../../contracts/standards.js'
import type { NetSession } from './integration-component-net.js'
import { FORGET_PARTITIONS, isComponentFailure } from './integration-component-protocol.js'
import type { ComponentCallContext, ComponentErasure, ComponentFailure, ComponentOutcome, ComponentStart, FromComponent, ToComponent } from './integration-component-protocol.js'
import { MAX_NODES, ValueError, fromTable, toTable } from './integration-value.js'

/** The slice of a `Worker` this file uses. */
export interface ComponentWorker {
  postMessage: (message: ToComponent) => void
  terminate: () => void
  onmessage: ((event: { readonly data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onmessageerror: ((event: unknown) => void) | null
}

/** The part of the call a function of a provided code is handed (`IntegrationCallContext`). */
export interface ProvidedCallContext {
  readonly depth: number
  /** When the call must end, as a time in milliseconds; `Infinity` for a call that has no deadline, which no timer here ends. */
  readonly deadlineAt: number
  readonly signal: AbortSignal
  readonly use: OrivonUse
  readonly progress: (detail: string, fraction?: number) => void
  /**
   * Says the answer of the call is proven, at `block` when the component named one: handed on as the component said it, for the browser's context of the call to judge. Absent, a component's
   * `answer.prove` says nothing.
   */
  readonly prove?: (block?: number) => void
  /** What the caller asked of the proof of the answer (`UseOptions.proof`), when it asked: handed to the component as it came, so a function that can answer more when proof is wanted knows. */
  readonly proof?: 'with' | 'only'
  /** The opaque stamp of the space the browser keeps for the site the call serves, when it serves one (`IntegrationCallContext.partition`): handed to the component in its `call-context`, which is the only way it can drop what it kept under the stamp when the browser retires it. */
  readonly partition?: string
}

export interface ComponentHostDeps {
  /** Starts a Worker that runs the runtime of integration-component.ts. */
  readonly createWorker: () => ComponentWorker
  readonly start: Omit<ComponentStart, 'type' | 'role' | 'egress' | 'offline'>
  /** The Worker serves a run before any grant exists: it is told so, and the document, holding no network for it, refuses every socket it opens. */
  readonly offline?: boolean
  /**
   * Whether the component's type holds its network now, asked of the browser at each Worker start and never remembered, so a Worker
   * started after the grant was taken back has no sockets. Absent, no Worker has any.
   */
  readonly egress?: () => Promise<boolean>
  /** Makes the session that answers one Worker's sockets, given only to a Worker started with the network; closed when that Worker ends. */
  readonly net?: () => NetSession
  /** `orivon.use` on the integration's own behalf. */
  readonly use: OrivonUse
  readonly now?: () => number
  readonly setTimer?: (callback: () => void, ms: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
}

/** What a component said of being told: `done` once its export returned, `unsupported` when it does not export it. A failure is a rejection, never either. */
export type ComponentErased = Exclude<ComponentErasure, 'failed'>

export interface ComponentHost {
  /** One function of a provided code. Rejects with an error whose `code` is the failure the component returned, or `'unavailable'`. */
  call: (code: string, fn: string, args: readonly unknown[], context: ProvidedCallContext) => Promise<unknown>
  /**
   * Tells the component the browser retired `partitions` (at most `FORGET_PARTITIONS` texts, each one it was given): its `forgetting` export drops what it kept under each.
   * Starts the Worker when it sleeps, goes after every call and erasure asked before it, and resolves only once the export has returned: `unsupported` when the component
   * does not export it. Rejects `invalid` for what is not such a list, `timeout` past `ERASE_MS`, and `unavailable` when the component trapped, threw or could not start.
   */
  forget: (partitions: readonly string[]) => Promise<ComponentErased>
  /**
   * Tells the component the person cleared the data kept about sites: its `clearing` export drops everything it kept for any site and keeps what it holds on its own account.
   * Asked and answered as `forget` is.
   */
  clear: () => Promise<ComponentErased>
  /** Ends the Worker for good; every call waiting rejects. */
  close: () => void
  background: {
    /** Starts the second instance and resolves whether the component has something to run there; a component without it is stopped again. */
    start: () => Promise<boolean>
    stop: () => void
    /**
     * Called when the background instance ends. With no second argument it ended by itself, with the failure it ended in. With `'erasure'` the browser stopped it so that an erasure could enter the component, and
     * every erasure that was running or waiting has ended: the listener starts a fresh instance, which is no ending of the component's own and counts against nothing.
     */
    onEnded: (listener: (failure: ComponentFailure | undefined, by?: BackgroundStoppedBy) => void) => void
  }
}

/** Why the background instance ended when it did not end by itself. */
export type BackgroundStoppedBy = 'erasure'

/** What an erasure tells the component: the partitions it retired, or every site's data. */
type Erasure = { readonly kind: 'forget', readonly partitions: readonly string[] } | { readonly kind: 'clear' }

interface Pending {
  readonly id: number
  readonly code: string
  readonly fn: string
  readonly args: readonly unknown[]
  /** Set for an erasure, which waits in the queue and enters the component as a call does; it has no code and no function, and resolves `done` or `unsupported`. */
  readonly erase?: Erasure
  readonly context: ProvidedCallContext
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  /** The words the component gave for the failure it may end the call with; kept only for the call it was given for, and read only when the call ends `unavailable`. */
  words: string | undefined
  /** The timer that ends the call at its deadline; none for a call that has no deadline. An erasure's is armed again when it becomes the entry in flight. */
  timer: unknown
  /** How many entries had settled when an erasure's timer was armed: one that fires while entries before it have settled since was waiting, not stalled, and is armed again. */
  settledAtArm?: number
  /** Stops listening for the asker to leave, which ends a call that has no deadline. */
  release: (() => void) | undefined
}

interface Instance {
  readonly worker: ComponentWorker
  readonly ready: Promise<void>
  alive: boolean
  /** Whether the Worker has said it is ready; until then a call's deadline does not stop it. */
  started: boolean
  /** Whether the component exports something to run between calls; known once it is ready. */
  hasBackground: boolean
  /** The sockets of a Worker started with the network. */
  net: NetSession | undefined
  /** Ends the wait for `ready` of an instance that was stopped before it said it was ready; the wait of one that was ready is over already. */
  refuse: (reason: string) => void
}

/** An OrivonError code mapped to the nearest failure the component can be told; anything else is `unavailable`. */
function failureFor (error: unknown): ComponentFailure {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  return isComponentFailure(code) ? code : 'unavailable'
}

/** How long a Worker may take to compile and instantiate before it is stopped, whatever the calls waiting. */
const START_MS = 30_000

/**
 * How long an erasure may take, from the time it is the entry in the component, before its Worker is stopped and it fails: inside the minute the browser waits for a host to say it dropped what it
 * kept, so the Worker is free again for the calls behind it by then. The stamps stay owed to the component, and are told again. An erasure that waits behind others is ended only when nothing
 * before it settles for this long, so the batches of a Clear are each given this time, not one window between them.
 */
export const ERASE_MS = 50_000

/** The most arguments one call takes, asked of a component or made by one: far above what any function of a code declares, and few enough to walk at once. */
export const MAX_USE_ARGS = 64

/** The most nodes all the arguments of one `uses.call` hold together: one value as large as a table may be, and as much again beside it. */
const MAX_USE_NODES = 2 * MAX_NODES

/** Whether the arguments of a `uses.call` are a list short and small enough to expand, told before any of them is walked. */
function boundedArgs (args: unknown): args is unknown[] {
  if (!Array.isArray(args) || args.length > MAX_USE_ARGS) return false
  const nodes = (args as unknown[]).reduce<number>((sum, table) => {
    const list = (table as { nodes?: unknown } | null | undefined)?.nodes
    return Array.isArray(list) ? sum + list.length : sum
  }, 0)
  return nodes <= MAX_USE_NODES
}

/** The most distinct reasons for an export read as missing that the host writes to its log. */
const MAX_REFUSALS_LOGGED = 4

/** The most characters of the reason a component gave for a failed erasure that the host writes to its log. */
const REASON_LOG_LENGTH = 200

/** What a component is told remains of a call that has no deadline: the largest whole number of milliseconds JavaScript holds exactly, which no call spends. */
export const UNBOUNDED_REMAINING_MS = Number.MAX_SAFE_INTEGER

const failed = (code: ComponentFailure, message: string): Error => Object.assign(new Error(message), { code })

/** The error of a call the component ended `unavailable`, with the words it gave for it: the browser's context decides which of them a page may read. */
const failedWithWords = (words: string | undefined): Error => words === undefined ? failed('unavailable', 'the component returned a failure') : Object.assign(failed('unavailable', 'the component returned a failure'), { words })

/** Milliseconds until `deadlineAt`, never negative; the browser's infinite deadline, which a call with no deadline has, leaves no end to wait for. */
const remainingTo = (deadlineAt: number, at: number): number => Number.isFinite(deadlineAt) ? Math.max(0, deadlineAt - at) : UNBOUNDED_REMAINING_MS

export function createComponentHost (deps: ComponentHostDeps): ComponentHost {
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
  const clearTimer = deps.clearTimer ?? ((timer) => { clearTimeout(timer as ReturnType<typeof setTimeout>) })
  const queue: Pending[] = []
  let nextId = 0
  let current: Pending | undefined
  let instance: Instance | undefined
  let closed = false
  let background: Instance | undefined
  let backgroundEnded: Array<(failure: ComponentFailure | undefined, by?: BackgroundStoppedBy) => void> = []
  /** Whether an erasure stopped the background instance, or refused to let one start, which its listeners are told to start once no erasure runs or waits. */
  let backgroundStopped = false

  /** Answers one `uses.call` of a component; `serving` names the inbound call it makes the request for. */
  const answerUse = async (message: Extract<FromComponent, { type: 'component-uses' }>, serving: Pending | undefined): Promise<ComponentOutcome> => {
    try {
      if (message.serving !== undefined && message.serving !== serving?.id) return { ok: false, failure: 'invalid' }
      if (typeof message.code !== 'string' || typeof message.function !== 'string' || !boundedArgs(message.args)) return { ok: false, failure: 'invalid' }
      const args = message.args.map(fromTable)
      const use = message.serving === undefined ? deps.use : (serving as Pending).context.use
      const handle = await use(message.code as never)
      const fn = handle === null ? undefined : (handle as unknown as Record<string, unknown>)[message.function]
      if (typeof fn !== 'function') return { ok: false, failure: handle === null ? 'unavailable' : 'invalid' }
      return { ok: true, value: toTable(await (fn as (...rest: unknown[]) => Promise<unknown>)(...args)) }
    } catch (error) {
      return { ok: false, failure: error instanceof ValueError ? 'invalid' : failureFor(error) }
    }
  }

  /** The words already logged of an export read as missing, so a Worker that starts again says nothing more of the same. */
  const loggedRefusals = new Set<string>()
  const logRefused = (reason: unknown): void => {
    if (typeof reason !== 'string') return
    const words = reason.slice(0, REASON_LOG_LENGTH)
    if (loggedRefusals.has(words) || loggedRefusals.size >= MAX_REFUSALS_LOGGED) return
    loggedRefusals.add(words)
    console.warn(`[orivon] the component's export is read as missing, so the browser cannot tell it what it retired through it: ${words}`)
  }

  /** Ends an instance for good: its Worker is stopped, every socket it held is closed, and what waited for it to be ready is told it never will be. */
  const stop = (instance: Instance, reason = 'the component was stopped before it was ready'): void => {
    instance.alive = false
    instance.net?.close()
    try { instance.worker.terminate() } catch { /* already stopped */ }
    instance.refuse(reason)
  }

  const open = (role: ComponentStart['role'], serving: () => Pending | undefined, onGone: (instance: Instance, failure: ComponentFailure | undefined) => void): Instance => {
    const worker = deps.createWorker()
    let settle!: { resolve: () => void, reject: (error: Error) => void }
    const ready = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
    ready.catch(() => {})
    const made: Instance = { worker, ready, alive: true, started: false, hasBackground: false, net: undefined, refuse: (reason) => { clearTimer(startTimer); settle.reject(failed('unavailable', reason)) } }
    const startTimer = setTimer(() => { gone('the component did not start in time', undefined) }, START_MS)
    const gone = (reason: string, failure: ComponentFailure | undefined): void => {
      if (!made.alive) return
      stop(made, reason)
      if (!made.started) console.warn(`[orivon] the component did not start: ${reason}`)
      onGone(made, failure)
    }
    worker.onmessage = (event) => {
      if (!made.alive) return
      const message = event.data as FromComponent
      if (typeof message !== 'object' || message === null) return
      if (message.type === 'component-ready') {
        made.hasBackground = message.background
        made.started = true
        clearTimer(startTimer)
        for (const reason of Array.isArray(message.refused) ? message.refused.slice(0, MAX_REFUSALS_LOGGED) : []) logRefused(reason)
        settle.resolve()
      }
      else if (message.type === 'component-failed') gone(String(message.reason), undefined)
      else if (message.type === 'component-result') finish(made, message)
      else if (message.type === 'component-erased') finishErasure(made, message)
      else if (message.type === 'component-background-ended') gone('the background run ended', message.failure)
      else if (message.type === 'component-net') {
        const asked = message.id
        const answered = made.net === undefined ? Promise.resolve({ ok: false as const, code: 'denied' }) : made.net.handle(message.request)
        void answered.then((outcome) => {
          if (made.alive) worker.postMessage({ type: 'component-net-reply', id: asked, outcome })
        })
      } else if (message.type === 'component-progress') {
        // Only the call the Worker is serving now has a screen to be shown on; a line for another call, or one that comes after the call ended, is dropped.
        const held = role === 'provider' ? serving() : undefined
        if (held !== undefined && message.serving === held.id && typeof message.detail === 'string') {
          try { held.context.progress(message.detail, typeof message.fraction === 'number' ? message.fraction : undefined) } catch { /* a line never fails the call */ }
        }
      } else if (message.type === 'component-prove' || message.type === 'component-unavailable') {
        // Only the call the Worker is serving now can be said anything of; a mark for another call, or one that comes after the call ended, is dropped.
        const held = role === 'provider' ? serving() : undefined
        if (held !== undefined && message.serving === held.id) {
          if (message.type === 'component-unavailable') {
            if (typeof message.words === 'string') held.words = message.words
          } else if (message.block === undefined || typeof message.block === 'number') {
            try { held.context.prove?.(message.block) } catch { /* a mark never fails the call */ }
          }
        }
      } else if (message.type === 'component-uses') {
        void answerUse(message, role === 'provider' ? serving() : undefined).then((outcome) => {
          if (made.alive) worker.postMessage({ type: 'component-uses-reply', id: message.id, outcome })
        })
      }
    }
    worker.onerror = () => { gone('the component\'s Worker failed', undefined) }
    worker.onmessageerror = () => { gone('the component sent a message that could not be read', undefined) }
    const begin = async (): Promise<void> => {
      const holds = deps.net !== undefined && deps.egress !== undefined && await deps.egress().catch(() => false)
      if (!made.alive) return
      if (holds) made.net = deps.net?.()
      worker.postMessage({ type: 'integration-component', role, ...deps.start, egress: holds, ...(deps.offline === true && !holds ? { offline: true } : {}) })
    }
    begin().catch((error: unknown) => { gone(String((error as Error)?.message ?? error), undefined) })
    return made
  }

  const drop = (pending: Pending): void => {
    if (pending.timer !== undefined) clearTimer(pending.timer)
    pending.release?.()
  }

  /** Whether an erasure runs or waits for the component. */
  const erasing = (): boolean => current?.erase !== undefined || queue.some((waiting) => waiting.erase !== undefined)

  /**
   * Tells the background instance's listeners they may start one, when an erasure stopped it or refused to let it start and no erasure runs or waits any more: a batch of erasures
   * is one stretch in which no instance runs, since a fresh one would read files an erasure is half way through and could write them back after the browser was told they were dropped. Erasures asked together are one stretch; a later erasure asked after the first of them returned (a Clear's stamps, asked once its clear said the component has no such export) begins another.
   */
  const backgroundMayStart = (): void => {
    if (!backgroundStopped || closed || erasing()) return
    backgroundStopped = false
    for (const listener of backgroundEnded) listener(undefined, 'erasure')
  }

  /** How many entries have settled: an erasure that waits is not stalled while this moves. */
  let settledCount = 0

  /** Arms the time an erasure may take, from now. */
  const arm = (pending: Pending): void => {
    if (pending.timer !== undefined) clearTimer(pending.timer)
    pending.settledAtArm = settledCount
    pending.timer = setTimer(() => { overran(pending) }, ERASE_MS)
  }

  const settleCurrent = (run: (pending: Pending) => void): void => {
    const pending = current
    current = undefined
    if (pending === undefined) return
    settledCount += 1
    drop(pending)
    run(pending)
    if (pending.erase !== undefined) backgroundMayStart()
    queueMicrotask(drain)
  }

  /**
   * The background instance shares the component's files with the instance that serves calls and may hold in memory what an erasure drops, but it is inside its `run`, which a second entry
   * would corrupt (see README.md's Design notes). So an erasure stops it first, and its listeners hear it ended once the erasure has, which is when its supervisor starts a fresh one.
   */
  const stopBackgroundForErasure = (): void => {
    const running = background
    if (running?.alive !== true) return
    background = undefined
    stop(running)
    backgroundStopped = true
  }

  const finish = (from: Instance, message: Extract<FromComponent, { type: 'component-result' }>): void => {
    if (from !== instance || current?.id !== message.id) return
    settleCurrent((pending) => {
      const { outcome } = message
      if (outcome.ok) {
        try { pending.resolve(fromTable(outcome.value)) } catch (error) { pending.reject(failed('invalid', String((error as Error).message))) }
      } else {
        pending.reject(outcome.failure === 'unavailable' || !isComponentFailure(outcome.failure) ? failedWithWords(pending.words) : failed(outcome.failure, 'the component returned a failure'))
      }
    })
  }

  const finishErasure = (from: Instance, message: Extract<FromComponent, { type: 'component-erased' }>): void => {
    const pending = current
    if (from !== instance || pending?.id !== message.id || pending.erase === undefined) return
    const { outcome } = message
    if (outcome !== 'done' && outcome !== 'unsupported') {
      const reason = typeof message.reason === 'string' ? message.reason.slice(0, REASON_LOG_LENGTH) : 'no reason given'
      console.warn(`[orivon] the component did not ${pending.erase.kind === 'forget' ? 'forget' : 'clear'}: ${reason}`)
    }
    settleCurrent((settling) => {
      if (outcome === 'done' || outcome === 'unsupported') settling.resolve(outcome)
      else settling.reject(failed('unavailable', 'the component did not drop what it kept'))
    })
  }

  /** The Worker is stopped: every call that ran in it is over, and the next call starts a fresh one. */
  const lose = (code: ComponentFailure, message: string): void => {
    const lost = instance
    instance = undefined
    if (lost?.alive === true) stop(lost)
    settleCurrent((pending) => { pending.reject(failed(code, message)) })
  }

  /** A call ends before its answer: its Worker is stopped when it runs one, and it is dropped from the queue when it waits for one. */
  const ended = (pending: Pending, code: ComponentFailure, why: string): void => {
    if (current === pending && instance?.started === false) { settleCurrent((p) => { p.reject(failed(code, `${why} while the component started`)) }); return }
    if (current === pending) { lose(code, why); return }
    const at = queue.indexOf(pending)
    if (at >= 0) {
      queue.splice(at, 1)
      drop(pending)
      pending.reject(failed(code, `${why} while waiting`))
      if (pending.erase !== undefined) backgroundMayStart()
    }
  }

  const overran = (pending: Pending): void => {
    // An erasure that waits is late only when nothing before it has settled for the time an erasure may take.
    if (pending.erase !== undefined && pending.settledAtArm !== settledCount && queue.includes(pending)) { arm(pending); return }
    ended(pending, 'timeout', 'the call outlived its deadline')
  }

  const drain = (): void => {
    if (current !== undefined || closed) return
    const pending = queue.shift()
    if (pending === undefined) return
    if (pending.context.signal.aborted) { drop(pending); pending.reject(failed('unavailable', 'the asker left')); queueMicrotask(drain); return }
    current = pending
    if (pending.erase !== undefined) arm(pending)
    instance ??= open('provider', () => current, (gone) => { if (instance === gone) lose('unavailable', 'the component stopped') })
    const running = instance
    running.ready.then(() => {
      if (current !== pending || instance !== running) return
      if (pending.erase !== undefined) {
        stopBackgroundForErasure()
        try {
          running.worker.postMessage(pending.erase.kind === 'forget' ? { type: 'component-forget', id: pending.id, partitions: pending.erase.partitions } : { type: 'component-clear', id: pending.id })
        } catch (error) {
          settleCurrent((p) => { p.reject(failed('invalid', String((error as Error).message))) })
        }
        return
      }
      const remainingMs = remainingTo(pending.context.deadlineAt, now())
      const { proof, partition } = pending.context
      const context: ComponentCallContext = { id: pending.id, depth: pending.context.depth, remainingMs, ...(proof === undefined ? {} : { proof }), ...(typeof partition === 'string' && partition !== '' ? { partition } : {}) }
      try {
        running.worker.postMessage({ type: 'component-call', id: pending.id, code: pending.code, function: pending.fn, args: pending.args.map(toTable), context })
      } catch (error) {
        settleCurrent((p) => { p.reject(failed('invalid', String((error as Error).message))) })
      }
    }, (error: Error) => {
      if (current === pending) settleCurrent((p) => { p.reject(failed('unavailable', error.message)) })
    })
  }

  /** Queues an erasure behind what was asked before it, and arms the time it may take. */
  const erase = async (erasure: Erasure): Promise<ComponentErased> => await new Promise<ComponentErased>((resolve, reject) => {
    if (closed) { reject(failed('unavailable', 'the host is closed')); return }
    nextId += 1
    const context: ProvidedCallContext = { depth: 0, deadlineAt: now() + ERASE_MS, signal: new AbortController().signal, use: deps.use, progress: () => {} }
    const pending: Pending = { id: nextId, code: '', fn: erasure.kind, args: [], erase: erasure, context, resolve: resolve as (value: unknown) => void, reject, words: undefined, timer: undefined, release: undefined }
    arm(pending)
    queue.push(pending)
    drain()
  })

  return {
    forget: async (partitions) => {
      if (!Array.isArray(partitions) || partitions.length > FORGET_PARTITIONS || partitions.some((partition) => typeof partition !== 'string')) throw failed('invalid', `forget takes at most ${FORGET_PARTITIONS} texts`)
      // Nothing named is nothing to drop, and a sleeping component is not woken to be told so.
      if (partitions.length === 0) return 'done'
      return await erase({ kind: 'forget', partitions: [...partitions] })
    },
    clear: async () => await erase({ kind: 'clear' }),
    call: async (code, fn, args, context) => await new Promise<unknown>((resolve, reject) => {
      if (closed) { reject(failed('unavailable', 'the host is closed')); return }
      // The asker's list goes through `map` on this thread as a component's does, so it is held to the same length.
      if (args.length > MAX_USE_ARGS) { reject(failed('invalid', `a call takes at most ${MAX_USE_ARGS} arguments`)); return }
      nextId += 1
      const pending: Pending = { id: nextId, code, fn, args, context, resolve, reject, words: undefined, timer: undefined, release: undefined }
      if (Number.isFinite(context.deadlineAt)) {
        pending.timer = setTimer(() => { overran(pending) }, Math.max(0, context.deadlineAt - now()))
      } else {
        // No timer ends this call, so the asker leaving does: a component cannot be told to stop, only stopped.
        if (context.signal.aborted) { reject(failed('unavailable', 'the asker left')); return }
        const left = (): void => { ended(pending, 'unavailable', 'the asker left') }
        context.signal.addEventListener('abort', left, { once: true })
        pending.release = () => { context.signal.removeEventListener('abort', left) }
      }
      queue.push(pending)
      drain()
    }),
    close: () => {
      closed = true
      lose('unavailable', 'the host is closed')
      for (const pending of queue.splice(0)) { drop(pending); pending.reject(failed('unavailable', 'the host is closed')) }
      if (background !== undefined) stop(background)
      background = undefined
    },
    background: {
      start: async () => {
        if (closed || background?.alive === true) return background?.alive === true
        // An erasure runs or waits: an instance started now would read files it is half way through dropping. Its listeners start one after the last erasure.
        if (erasing()) { backgroundStopped = true; return false }
        const made = open('background', () => undefined, (gone, failure) => {
          if (background !== gone) return
          background = undefined
          for (const listener of backgroundEnded) listener(failure)
        })
        background = made
        const ready = await made.ready.then(() => made.hasBackground, () => false)
        if (!ready && background === made) { stop(made); background = undefined }
        return ready
      },
      stop: () => {
        const stopped = background
        background = undefined
        backgroundStopped = false
        if (stopped?.alive === true) stop(stopped)
      },
      onEnded: (listener) => { backgroundEnded = [...backgroundEnded, listener] }
    }
  }
}
