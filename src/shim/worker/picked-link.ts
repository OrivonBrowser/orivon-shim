// A child run by the app's child host (ADR-0046) is served its orivon.* there, where the page's table of picks
// (../../shim-electron/picked-paths.ts) does not reach. Its calls on a pick come back to the page over the child's own
// messages: the host asks (`picksOfThePage`), the page answers (`answeringPicks`), and a file opened in the pick stays
// in the page, known to the other end by a number. The pick's own watch does not cross: the child looks instead
// (../fs/watch-picked.ts).

import { toWireError, type FromWorker, type WireError, type WorkerLike } from './protocol.js'
import { servePicked } from './served-picks.js'
import type { PickCalls } from './symbols.js'

/** The host asks the page for one call on a pick. */
export interface PickedAsk {
  readonly type: 'picked'
  readonly call: number
  readonly id: string
  readonly member: string
  readonly args: readonly unknown[]
}

export type PickedAnswer =
  | { readonly type: 'picked-answer', readonly call: number, readonly value: unknown }
  | { readonly type: 'picked-answer', readonly call: number, readonly error: WireError & { readonly platformCode?: string } }

/** What a call on an open file may name. */
const OPEN_FILE: ReadonlySet<string> = new Set(['stat', 'read', 'write', 'truncate', 'sync', 'close'])

type Method = (...args: unknown[]) => unknown

const fault = (code: string, message: string): Error => Object.assign(new Error(message), { name: 'OrivonError', code })

/** The page's end: `worker` as given, with its asks for a pick answered here. What it left open is closed when it ends. */
export function answeringPicks (worker: WorkerLike, orivon: () => object): WorkerLike {
  const open = new Map<number, Record<string, Method>>()
  let opened = 0
  let over = false

  const shut = (): void => {
    over = true
    for (const handle of open.values()) Promise.resolve(handle['close']?.()).catch(() => {})
    open.clear()
  }

  const run = async ({ id, member, args }: PickedAsk): Promise<unknown> => {
    if (member === 'watch') throw fault('notSupported', 'a watch of a pick does not cross to a child host')
    if (member === 'file') {
      const [number, method, rest] = args as [number, string, unknown[]]
      const handle = open.get(number)
      if (handle === undefined || !OPEN_FILE.has(method)) throw fault('closed', 'handle is closed')
      if (method === 'close') open.delete(number)
      return await handle[method]?.(...rest)
    }
    const value = await servePicked(orivon(), member, [id, ...args])
    if (member !== 'open') return value
    const handle = value as Record<string, Method>
    if (over) {
      await handle['close']?.()
      throw fault('closed', 'the child has gone')
    }
    open.set(++opened, handle)
    return opened
  }

  const answer = async (ask: PickedAsk): Promise<void> => {
    let reply: PickedAnswer
    try {
      reply = { type: 'picked-answer', call: ask.call, value: await run(ask) }
    } catch (error) {
      const { platformCode } = (error ?? {}) as { platformCode?: unknown }
      reply = { type: 'picked-answer', call: ask.call, error: { ...toWireError(error), ...(typeof platformCode === 'string' ? { platformCode } : {}) } }
    }
    if (!over) worker.postMessage(reply)
  }

  const outer: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message) => { worker.postMessage(message) },
    terminate: () => { shut(); worker.terminate() }
  }
  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    const message = event.data
    if (message.type === 'picked') { void answer(message); return }
    if (message.type === 'failed' || message.type === 'gone' || message.type === 'crash' || (message.type === 'exit' && message.orphans !== true)) shut()
    outer.onmessage?.(event)
  }
  worker.onerror = (event) => { shut(); outer.onerror?.(event) }
  return outer
}

export interface PagePicks {
  /** What the host's server of one child asks for a pick it does not have. */
  readonly calls: PickCalls
  /** Whether `message`, from the page, was an answer to one of those. */
  answer: (message: { readonly type: string }) => boolean
  /** The page has gone, and its picks with it. */
  end: () => void
}

/** The host's end, for one child: `post` sends to the page. */
export function picksOfThePage (post: (message: FromWorker) => void): PagePicks {
  const waiting = new Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void }>()
  let asked = 0
  let gone = false

  const ask = async (id: string, member: string, args: readonly unknown[]): Promise<unknown> => await new Promise((resolve, reject) => {
    if (gone) { reject(fault('closed', 'the page that picked it has gone')); return }
    const call = ++asked
    waiting.set(call, { resolve, reject })
    post({ type: 'picked', call, id, member, args })
  })

  /** An open file of the pick, as the server describes a handle: its calls are asked of the page by its number. */
  const openFile = (id: string, number: number): object => {
    const call = (method: string) => async (...args: unknown[]): Promise<unknown> => await ask(id, 'file', [number, method, args])
    return {
      id: `${id}/${String(number)}`,
      closed: new Promise<void>(() => {}),
      ...Object.fromEntries([...OPEN_FILE].map((method) => [method, call(method)]))
    }
  }

  return {
    calls: async (id, member, args) => {
      const value = await ask(id, member, args)
      return member === 'open' ? openFile(id, value as number) : value
    },
    answer: (message) => {
      if (message.type !== 'picked-answer') return false
      const reply = message as PickedAnswer
      const call = waiting.get(reply.call)
      waiting.delete(reply.call)
      if ('error' in reply) call?.reject(Object.assign(new Error(reply.error.message), reply.error))
      else call?.resolve(reply.value)
      return true
    },
    end: () => {
      gone = true
      for (const call of waiting.values()) call.reject(fault('closed', 'the page that picked it has gone'))
      waiting.clear()
    }
  }
}
