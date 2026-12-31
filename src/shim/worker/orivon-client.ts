// A Worker's orivon: every method becomes a call over a MessagePort to the
// page (orivon-server.ts), and every handle that comes back becomes an
// object whose methods call back by the handle's number. The shape matches
// window.orivon, so the Node shim and the WASI host run unchanged on it.
// Where shared memory exists, a synchronous twin of the same shape sits
// under SYNCHRONOUS: each call blocks until the page answers.

import { arrived } from '../fs/outside.js'
import type { PageMail } from './page-wait.js'
import { encode, Mailbox, PLATFORM } from './port-mailbox.js'
import type { CallBody, HandleDescriptor, Request, ServerMessage } from './orivon-server.js'
import type { WireError } from './protocol.js'
import { opensByName } from './by-name.js'
import { FAR_LOCKS, PICKS } from './symbols.js'
import { callDeadline } from './call-deadline.js'
import { NAMES_OF, nameClockIfAny, nameClockOver } from './name-clock.js'
import { workerLane } from './datagram-lane.js'
import { isWritableDescriptor, type Sending, sendingWritable } from './relayed-writable.js'
import { holdHandle, kHandleRef, trackHandle } from '../net/handle-ref.js'
import { CALL_BY, SPAWN_SYNC, STORE_CHANGE, STORE_SHARED, SYNCHRONOUS, type SharesNames, type StoreChanger, awaitReply, createChannelBuffer, decodeReply, hasSharedMemory } from './sync-channel.js'

/** Top-level members of `orivon` that are calls themselves, not namespaces of calls. */
const TOP_LEVEL_CALLABLE: readonly string[] = ['use', 'pay', 'fetch']

interface Pending { resolve: (value: unknown) => void, reject: (error: unknown) => void }

function isDescriptor (value: unknown): value is HandleDescriptor {
  return typeof value === 'object' && value !== null && typeof (value as { __orivonHandle?: unknown }).__orivonHandle === 'number'
}

function toError (wire: WireError & { platformCode?: string }): Error {
  return Object.assign(new Error(wire.message), {
    name: wire.name,
    ...(wire.code === undefined ? {} : { code: wire.code }),
    ...(wire.platformCode === undefined ? {} : { platformCode: wire.platformCode })
  })
}

/** Without SharedArrayBuffer a Worker cannot block on the page, so readFileSync refuses by name. */
function syncUnavailable (): never {
  throw Object.assign(new Error('orivon.fs.readFileSync is not available in a Worker of an app that is not cross-origin isolated: use the asynchronous fs calls'), {
    name: 'OrivonShimError', api: 'orivon.fs.readFileSync', reason: 'not-applicable'
  })
}

/** A forked child's liveness: a pending call or an open handle keeps it running. */
export interface ClientActivity {
  /** Refuses a call of a child that is over (child-over.ts): throws for a `sync` one, and else gives what never settles. */
  refuses?: (sync?: boolean) => Promise<never> | undefined
  ref (): void
  unref (): void
}

export function createOrivonClient (port: MessagePort, activity?: ClientActivity, mail?: PageMail): Record<string, unknown> {
  const pending = new Map<number, Pending>()
  const closedHandles = new Map<number, { resolve: () => void, reject: (error: unknown) => void }>()
  const streams = new Map<number, ReadableStreamDefaultController<unknown>>()
  /** The page's writable streams this Worker writes, until each is over. */
  const writables = new Map<number, Sending>()
  let nextId = 1

  const queue = mail === undefined ? undefined : new Mailbox(mail.requests)
  /** A request goes in the memory a waiting page reads, with the port saying so; one the memory cannot hold, on the port. */
  const send = (request: Request): void => {
    const bytes = queue === undefined ? undefined : encode(request)
    if (bytes === undefined || queue!.write(PLATFORM, bytes) === undefined) port.postMessage(request)
    else port.postMessage({ 'orivon.req': true } satisfies Request)
  }

  /** A reply said that files of the site have several names (STORE_SHARED). */
  let shared = false

  /** The time after which the calls started now must not be made (CALL_BY). */
  let limit: number | undefined
  const callBy = (by: number, run: () => unknown): unknown => {
    const before = limit
    limit = by
    try {
      return run()
    } finally {
      limit = before
    }
  }
  // The page counts the changes to names for this Worker, which it knows by its clock (name-clock.ts).
  if (hasSharedMemory() && typeof (globalThis as { document?: unknown }).document === 'undefined') nameClockOver((id, cells) => { send({ names: { id, cells } }) })
  /** The realm this Worker serves whose call is being made. */
  let namesOf: string | undefined
  const callFor = (id: string | undefined, run: () => unknown): unknown => {
    const before = namesOf
    namesOf = id ?? ''
    try {
      return run()
    } finally {
      namesOf = before
    }
  }
  const timed = (body: CallBody): CallBody & { by?: number, shared?: true, byName?: true, namesOf?: string } => {
    const shares = (globalThis as SharesNames)[STORE_SHARED]?.() === true
    const held = callDeadline()
    const by = limit === undefined || held === undefined ? limit ?? held : Math.min(limit, held)
    const named = 'path' in body && body.path[1] === 'open' && opensByName()
    const whose = 'path' in body && body.path[0] === 'fs' ? namesOf ?? nameClockIfAny()?.id : undefined
    return by === undefined && !shares && !named && whose === undefined ? body : { ...body, ...(whose === undefined ? {} : { namesOf: whose }), ...(by === undefined ? {} : { by }), ...(shares ? { shared: true } : {}), ...(named ? { byName: true } : {}) }
  }

  /** `signal`, the Worker's AbortSignal (it cannot cross the port): its abort is sent as `{ abandon: id }` (ADR-0071). */
  /** Calls whose answers say nothing of anybody but the files that were asked about. */
  const quiet = new Set<number>()
  const call = async (body: CallBody, signal?: AbortSignal, ofFile = 'path' in body && body.path[0] === 'fs'): Promise<unknown> => {
    const never = activity?.refuses?.()
    if (never) await never
    const id = nextId++
    const request = timed(body)
    const onAbort = (): void => { send({ abandon: id }) }
    activity?.ref()
    try {
      const value = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        if (ofFile) quiet.add(id)
        send({ ...request, id, ...(signal === undefined ? {} : { abandonable: true as const }) })
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted === true) onAbort()
      })
      // An open file keeps nothing running, as in Node: only its calls in flight do.
      if ('path' in body && (body.path[0] === 'fs' || body.path[0] === 'picked') && typeof value === 'object' && value !== null) holdHandle(value, false)
      return value
    } finally {
      signal?.removeEventListener('abort', onAbort)
      activity?.unref()
    }
  }

  const decode = (value: unknown): unknown => {
    if (isDescriptor(value)) return handleOf(value)
    if (isWritableDescriptor(value)) {
      const sending = sendingWritable(value.stream)
      writables.set(value.__orivonWritable, sending)
      return sending.stream
    }
    if (Array.isArray(value)) return value.map(decode)
    if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value) || value instanceof ArrayBuffer ||
      value instanceof ReadableStream || value instanceof WritableStream) return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]))
  }

  const pumpedStream = (id: number): ReadableStream<unknown> => new ReadableStream({
    start: (controller) => { streams.set(id, controller) },
    pull: () => { send({ pull: id }) },
    cancel: () => { streams.delete(id); send({ cancel: id }) }
  }, { highWaterMark: 0 })

  /** A code handle as the page builds it: frozen, no prototype, `code` and its functions. It holds nothing open, so it neither closes nor keeps a child alive. */
  const codeHandleOf = (descriptor: HandleDescriptor): Record<string, unknown> => {
    const handle = Object.assign(Object.create(null) as Record<string, unknown>, decode(descriptor.data))
    for (const method of descriptor.methods) handle[method] = async (...args: unknown[]) => await call({ handle: descriptor.__orivonHandle, method, args })
    return Object.freeze(handle)
  }

  /** A page's promise on a handle, as one call that settles when it does; unread, a rejection is nobody's unhandled one, as `closed` is. */
  const awaitedValue = (handle: number, name: string): Promise<unknown> => {
    const settled = call({ handle, awaited: name })
    settled.catch(() => {})
    return settled
  }

  const handleOf = (descriptor: HandleDescriptor): Record<string, unknown> => {
    if (descriptor.code === true) return codeHandleOf(descriptor)
    const handle: Record<string, unknown> = { ...(decode(descriptor.data) as Record<string, unknown>) }
    const isFile = descriptor.methods.includes('truncate')
    const writing = Object.values(descriptor.data).filter(isWritableDescriptor).map(({ __orivonWritable: id }) => id)
    if (descriptor.datagrams !== undefined) {
      const { port: lane, writable: id } = descriptor.datagrams
      const { readable, sending } = workerLane(lane, (wired) => toError(wired as WireError))
      writables.set(id, sending)
      writing.push(id)
      Object.assign(handle, { readable, writable: sending.stream })
    }
    for (const method of descriptor.methods) {
      handle[method] = async (...args: unknown[]) => {
        const sent = method === 'close' ? writing.flatMap((id) => { const count = writables.get(id)?.sent() ?? 0; return count > 0 ? [[id, count] as const] : [] }) : []
        const answer = await call({ handle: descriptor.__orivonHandle, method, args, ...(sent.length > 0 ? { sent } : {}) }, undefined, isFile)
        if (method === 'close' && descriptor.untold === true) over(descriptor.__orivonHandle)
        return answer
      }
    }
    for (const [name, id] of Object.entries(descriptor.pumped)) handle[name] = pumpedStream(id)
    for (const name of descriptor.awaited ?? []) handle[name] = awaitedValue(descriptor.__orivonHandle, name)
    const reference = trackHandle(activity)
    Object.assign(handle, { [kHandleRef]: reference.set })
    handle.closed = new Promise<void>((resolve, reject) => { closedHandles.set(descriptor.__orivonHandle, { resolve, reject }) })
      .finally(reference.release)
    ;(handle.closed as Promise<void>).catch(() => {})
    return handle
  }

  const over = (id: number, error?: WireError): void => {
    const waiter = closedHandles.get(id)
    closedHandles.delete(id)
    if (error === undefined) waiter?.resolve()
    else waiter?.reject(toError(error))
  }

  port.onmessage = (event: MessageEvent<ServerMessage>) => {
    const message = event.data
    if (!('id' in message) || !quiet.delete(message.id)) arrived()
    if ('closed' in message) {
      over(message.closed, message.error)
    } else if ('written' in message) {
      const sending = writables.get(message.written)
      writables.delete(message.written)
      sending?.over(message.error === undefined ? undefined : toError(message.error))
    } else if ('stream' in message) {
      const controller = streams.get(message.stream)
      if (message.error !== undefined) { controller?.error(toError(message.error)); streams.delete(message.stream) }
      else if (message.done === true) { controller?.close(); streams.delete(message.stream) }
      else controller?.enqueue(decode(message.chunk))
    } else {
      if (message.shared === true) shared = true
      const waiter = pending.get(message.id)
      pending.delete(message.id)
      if (message.ok) waiter?.resolve(decode(message.value))
      else waiter?.reject(toError(message.error))
    }
  }

  let channel: SharedArrayBuffer | undefined = mail?.replies
  const callSync = (body: CallBody): unknown => {
    activity?.refuses?.(true)
    if (channel === undefined) {
      const created = createChannelBuffer()
      send({ syncBuffer: created })
      channel = created
    }
    const buffer = channel
    const reply = decodeReply(awaitReply(buffer, () => { send({ ...timed(body), id: nextId++, sync: true }) }, () => { send({ syncMore: true }) })) as ServerMessage
    if (!('id' in reply)) throw new TypeError('a synchronous call was answered with something other than its reply')
    if (reply.shared === true) shared = true
    if (!reply.ok) throw toError(reply.error)
    return decodeSync(reply.value)
  }

  /** A handle returned synchronously: its methods block too. An open file keeps no child alive, as in Node. */
  const decodeSync = (value: unknown): unknown => {
    if (isDescriptor(value)) {
      const handle: Record<string, unknown> = { ...(decodeSync(value.data) as Record<string, unknown>) }
      for (const method of value.methods) handle[method] = (...args: unknown[]) => callSync({ handle: value.__orivonHandle, method, args })
      return handle
    }
    if (Array.isArray(value)) return value.map(decodeSync)
    if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeSync(item)]))
  }

  /** `net.connect` and `net.connectSecure` take a `signal`; the call goes without it, and its abort follows as a message. */
  const callAbandonable = async (path: readonly string[], opts: unknown): Promise<unknown> => {
    const { signal, ...rest } = (typeof opts === 'object' && opts !== null ? opts : {}) as { signal?: unknown }
    return await call({ path, args: [signal === undefined && typeof opts !== 'object' ? opts : rest] }, signal instanceof AbortSignal ? signal : undefined)
  }

  const synchronous = hasSharedMemory() ? namespaces((name, member) => (...args: unknown[]) => callSync({ path: [name, member], args })) : undefined
  /** Set only where a Worker can block (hasSharedMemory()): child_process.spawnSync's own route, over the same channel, never an orivon.* path. */
  const spawnSync = hasSharedMemory() ? (payload: unknown) => callSync({ spawnSync: payload }) : undefined

  const callables = new Map<string, unknown>(['use', 'pay'].map((name) => [name, async (...args: unknown[]) => { const value = await call({ path: [name], args }); return Array.isArray(value) ? Object.freeze(value) : value }]))
  // `orivon.fetch` is the page's own call: a Worker's is refused here with `unavailable` and never sent to the page.
  callables.set('fetch', async () => { throw toError({ name: 'OrivonError', message: 'orivon.fetch is not available in a Worker or a forked child: call it from the page', code: 'unavailable' }) })

  const storeChange: StoreChanger = {
    // Whether it tells of anybody else is for who asked to say, from the state it brings (../fs/link-changes.ts).
    ask: async (order) => await call({ storeChange: order }, undefined, true),
    block: hasSharedMemory() ? (order) => callSync({ storeChange: order }) : undefined
  }

  const farLocks = Object.fromEntries(['isHome', 'take', 'yields'].map((member) => [member, async (...args: unknown[]) => await call({ path: ['locks', member], args }, undefined, true)]))

  return namespaces((name, member) => {
    if (name === 'fs' && member === 'readFileSync') return synchronous === undefined ? syncUnavailable : (path: string) => callSync({ path: ['fs', 'readFile'], args: [path] })
    if (name === 'net' && (member === 'connect' || member === 'connectSecure')) return async (opts: unknown) => await callAbandonable([name, member], opts)
    return async (...args: unknown[]) => await call({ path: [name, member], args })
  }, new Map<symbol, () => unknown>([
    [SYNCHRONOUS, () => synchronous], [SPAWN_SYNC, () => spawnSync], [CALL_BY, () => callBy], [NAMES_OF, () => callFor], [STORE_CHANGE, () => storeChange], [STORE_SHARED, () => shared],
    [PICKS, () => (id: string, member: string, args: readonly unknown[]) => call({ path: ['picked', member], args: [id, ...args] })],
    // What it answers says nothing of the files: the call that took the lock does (../wasix/kernel/vfs/fresh.ts).
    [FAR_LOCKS, () => farLocks]
  ]), (name) => callables.get(name))
}

/**
 * A trap that reports whatever `get` answers as an own property: a spawn made
 * from inside a Worker serves this object to its own child, and
 * orivon-server.ts's serveOrivon finds a method only among an object's own
 * properties.
 */
function ownFromGet (read: (key: string) => unknown): Pick<ProxyHandler<object>, 'getOwnPropertyDescriptor'> {
  return {
    getOwnPropertyDescriptor: (_target, key) => {
      const value = typeof key === 'string' ? read(key) : undefined
      return value === undefined ? undefined : { value, writable: false, enumerable: true, configurable: true }
    }
  }
}

/** An orivon-shaped object whose every `orivon.<name>.<member>` is `method(name, member)`; `beside` is what it answers for a symbol, `callable` a member that is a call itself. */
function namespaces (method: (name: string, member: string) => unknown, beside?: ReadonlyMap<symbol, () => unknown>, callable?: (name: string) => unknown): Record<string, unknown> {
  const namespace = (name: string): object => {
    // Never a thenable, a primitive or anything awaited by accident.
    const member = (key: string | symbol): unknown => typeof key !== 'string' || key === 'then' ? undefined : method(name, key)
    return new Proxy({}, { get: (_target, key) => member(key), ...ownFromGet(member) })
  }
  const top = (name: string | symbol): unknown => {
    if (typeof name === 'symbol') return beside?.get(name)?.()
    if (name === 'then') return undefined
    if (name === 'version') return 0
    if (TOP_LEVEL_CALLABLE.includes(name)) return callable?.(name)
    return namespace(name)
  }
  return new Proxy({}, { get: (_target, name) => top(name), ...ownFromGet(top) }) as Record<string, unknown>
}
