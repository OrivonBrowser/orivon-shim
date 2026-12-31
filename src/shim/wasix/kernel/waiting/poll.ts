// `poll_oneoff`: what `poll`, `select`, `pselect` and the sleeps of the C library are made of. Subscriptions are read
// from the program's memory, the wait is on the files they name, and every one that is ready, or whose time has come,
// becomes an event.

import { unsigned } from '../../../wasi/memory.js'
import { fromMonotonic, untilRealtime } from '../clock.js'
import { E, fail } from '../errno.js'
import type { Call, OpenFile } from '../types.js'
import { Positioned } from '../vfs/positioned.js'

const SUBSCRIPTION_SIZE = 48
const EVENT_SIZE = 32
const CLOCK = 0
const FD_READ = 1
const FD_WRITE = 2
const ABSTIME = 1
const HANGUP = 1
/** Provisional: far past `FD_SETSIZE` doubled, and what keeps one call from allocating without bound. */
const MOST = 1 << 16

interface Event {
  readonly userdata: bigint
  readonly type: number
  readonly error: number
  readonly available: number
  readonly hangup: boolean
}

type Subscription =
  | { readonly type: typeof CLOCK, readonly userdata: bigint, readonly at: number | (() => number) }
  | { readonly type: typeof FD_READ | typeof FD_WRITE, readonly userdata: bigint, readonly file: OpenFile | undefined }

/** When a clock subscription fires, on `performance.now()`'s clock. A zero timeout is now, as for `poll`. */
function deadline (call: Call, clock: number, timeout: bigint, absolute: boolean): number | (() => number) {
  if (clock !== 0 && clock !== 1) throw fail(E.INVAL)
  if (!absolute) return performance.now() + Number(timeout) / 1e6
  const { clockOffsets } = call.process
  return clock === 0 ? untilRealtime(timeout, clockOffsets) : fromMonotonic(timeout, clockOffsets)
}

function read (call: Call, ptr: number, count: number): Subscription[] {
  const view = call.memory
  return Array.from({ length: count }, (_, index): Subscription => {
    const at = unsigned(ptr) + index * SUBSCRIPTION_SIZE
    const userdata = view.readU64(at)
    const type = view.readU8(at + 8)
    if (type === CLOCK) {
      const absolute = (view.readU16(at + 40) & ABSTIME) !== 0
      return { type, userdata, at: deadline(call, view.readU32(at + 16), view.readU64(at + 24), absolute) }
    }
    if (type !== FD_READ && type !== FD_WRITE) throw fail(E.INVAL)
    return { type, userdata, file: call.fds.get(view.readU32(at + 16))?.file }
  })
}

const timeOf = (at: number | (() => number)): number => typeof at === 'function' ? at() : at

function eventOf (subscription: Subscription, now: number): Event | undefined {
  const { userdata, type } = subscription
  const quiet = { userdata, type, error: E.SUCCESS, available: 0, hangup: false }
  if (subscription.type === CLOCK) return timeOf(subscription.at) <= now ? quiet : undefined
  if (subscription.file === undefined) return { ...quiet, error: E.BADF }
  const state = subscription.file.readiness()
  const ready = type === FD_READ ? state.readable : state.writable
  if (!ready && !state.hangup && state.error === 0) return undefined
  // A reader gone is told as a hang-up, as Wasmer does, so that `poll` answers POLLHUP rather than an error.
  const error = state.error === E.PIPE ? E.SUCCESS : state.error
  return { ...quiet, error, available: type === FD_READ ? state.available : 0, hangup: state.hangup }
}

/** A read of a regular file is told of as the bytes left in it, which only the store knows. */
async function countFiles (subscriptions: readonly Subscription[], events: Event[]): Promise<void> {
  for (const [index, event] of events.entries()) {
    const file = subscriptions.find((sub) => sub.type === FD_READ && sub.userdata === event.userdata)
    if (event.type !== FD_READ || file?.type !== FD_READ || !(file.file instanceof Positioned)) continue
    const at = file.file
    const left = await at.size().then((size) => Math.max(0, size - at.tell()), () => 0)
    events[index] = { ...event, available: left }
  }
}

export async function poll (call: Call, inPtr: number, outPtr: number, count: number, countPtr: number): Promise<void> {
  const total = unsigned(count)
  if (total === 0) throw fail(E.INVAL)
  if (total > MOST) throw fail(E['2BIG'])
  call.memory.bytes(inPtr, total * SUBSCRIPTION_SIZE)
  call.memory.bytes(outPtr, total * EVENT_SIZE)
  call.memory.bytes(countPtr, 4)

  const subscriptions = read(call, inPtr, total)
  const files = new Set(subscriptions.flatMap((sub) => sub.type !== CLOCK && sub.file !== undefined ? [sub.file] : []))
  const times = (of: readonly Subscription[]): Array<number | (() => number)> => of.flatMap((sub) => sub.type === CLOCK ? [sub.at] : [])
  const first = (of = subscriptions): number => Math.min(Infinity, ...times(of).map(timeOf))
  const until = times(subscriptions).some((at) => typeof at === 'function') ? () => first() : first()
  const look = (now: number, of = subscriptions): Event[] | undefined => {
    const events = of.flatMap((sub) => eventOf(sub, now) ?? [])
    return events.length > 0 ? events : undefined
  }
  const describe = (): string[] => subscriptions.flatMap((sub) => sub.type === CLOCK ? [] :
    [`a descriptor ${sub.type === FD_READ ? 'to read' : 'to write'}${eventOf(sub, performance.now()) === undefined ? '' : ': COULD GO ON'}`])
  let events = await call.wait(files, () => look(performance.now()), { until, describe })
  if (events === undefined) {
    // The time has come, so one clock at least is told of. Each is read once: two readings differ by their rounding.
    const once = subscriptions.map((sub) => sub.type === CLOCK ? { ...sub, at: timeOf(sub.at) } : sub)
    events = look(Math.max(first(once), performance.now()), once) ?? []
  }

  await countFiles(subscriptions, events)
  events.forEach((event, index) => {
    const at = unsigned(outPtr) + index * EVENT_SIZE
    call.memory.bytes(at, EVENT_SIZE).fill(0)
    call.memory.u64(at, event.userdata)
    call.memory.u16(at + 8, event.error)
    call.memory.u8(at + 10, event.type)
    if (event.type !== CLOCK) {
      call.memory.u64(at + 16, BigInt(event.available))
      call.memory.u16(at + 24, event.hangup ? HANGUP : 0)
    }
  })
  call.memory.u32(countPtr, events.length)
}
