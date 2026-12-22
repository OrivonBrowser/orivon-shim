// Arguments, environment, clocks, randomness, exit and poll_oneoff: the
// calls that touch no file.

import type { HostContext } from '../context.js'
import { type Op, sleep, waitStdin } from '../effects.js'
import { Errno } from '../errno.js'
import { encodeUtf8, unsigned } from '../memory.js'
import { WasiExit } from '../termination.js'
import { monotonicNs, randomBytes, realtimeNs } from '../time.js'
import type { ImportFamily } from './family.js'
import { Clock, EVENT_HANGUP, EventType, Rights, SUBSCRIPTION_CLOCK_ABSTIME } from './flags.js'
import { denies } from './rights.js'

/** How much random_get draws at a time, so a large request never allocates at once. */
const RANDOM_CHUNK = 65_536
const SUBSCRIPTION_SIZE = 48
const EVENT_SIZE = 32
const RESOLUTION_NS = 1_000n
function now (ctx: HostContext, clock: number): bigint | undefined {
  if (clock === Clock.REALTIME) return realtimeNs()
  if (clock === Clock.MONOTONIC) return monotonicNs()
  if (clock === Clock.PROCESS_CPUTIME || clock === Clock.THREAD_CPUTIME) return ctx.cpuNs()
  return undefined
}

/** argv or environ as preview1 lays them out: a pointer table, then the NUL-terminated strings. */
function writeStrings (ctx: HostContext, strings: readonly string[], tablePtr: number, bufPtr: number): number {
  let offset = unsigned(bufPtr)
  strings.forEach((text, index) => {
    const bytes = encodeUtf8(`${text}\0`)
    ctx.memory.u32(unsigned(tablePtr) + index * 4, offset)
    ctx.memory.bytes(offset, bytes.length).set(bytes)
    offset += bytes.length
  })
  return Errno.SUCCESS
}

function writeSizes (ctx: HostContext, strings: readonly string[], countPtr: number, sizePtr: number): number {
  ctx.memory.u32(countPtr, strings.length)
  ctx.memory.u32(sizePtr, strings.reduce((sum, text) => sum + encodeUtf8(text).length + 1, 0))
  return Errno.SUCCESS
}

interface Subscription {
  readonly userdata: bigint
  readonly type: number
  readonly fd: number
  /** Clock subscriptions: nanoseconds from now until it fires. */
  readonly waitNs: bigint
}

function readSubscriptions (ctx: HostContext, inPtr: number, count: number): Subscription[] | number {
  const subscriptions: Subscription[] = []
  for (let i = 0; i < count; i++) {
    const at = inPtr + i * SUBSCRIPTION_SIZE
    const userdata = ctx.memory.readU64(at)
    const type = ctx.memory.readU8(at + 8)
    if (type === EventType.CLOCK) {
      const clockNow = now(ctx, ctx.memory.readU32(at + 16))
      if (clockNow === undefined) return Errno.INVAL
      const timeout = ctx.memory.readU64(at + 24)
      const absolute = (ctx.memory.readU16(at + 40) & SUBSCRIPTION_CLOCK_ABSTIME) !== 0
      const waitNs = absolute ? timeout - clockNow : timeout
      subscriptions.push({ userdata, type, fd: -1, waitNs: waitNs > 0n ? waitNs : 0n })
    } else if (type === EventType.FD_READ || type === EventType.FD_WRITE) {
      subscriptions.push({ userdata, type, fd: ctx.memory.readU32(at + 16), waitNs: 0n })
    } else {
      return Errno.INVAL
    }
  }
  return subscriptions
}

function writeEvent (ctx: HostContext, at: number, subscription: Subscription, error: number): void {
  ctx.memory.bytes(at, EVENT_SIZE).fill(0)
  ctx.memory.u64(at, subscription.userdata)
  ctx.memory.u16(at + 8, error)
  ctx.memory.u8(at + 10, subscription.type)
}

export function environmentFunctions (ctx: HostContext): ImportFamily {
  return {
    sync: {
      args_sizes_get: (countPtr: number, sizePtr: number) => writeSizes(ctx, ctx.args, countPtr, sizePtr),
      args_get: (argvPtr: number, bufPtr: number) => writeStrings(ctx, ctx.args, argvPtr, bufPtr),
      environ_sizes_get: (countPtr: number, sizePtr: number) => writeSizes(ctx, ctx.env, countPtr, sizePtr),
      environ_get: (environPtr: number, bufPtr: number) => writeStrings(ctx, ctx.env, environPtr, bufPtr),
      clock_res_get: (clock: number, ptr: number) => {
        if (now(ctx, clock) === undefined) return Errno.INVAL
        ctx.memory.u64(ptr, RESOLUTION_NS)
        return Errno.SUCCESS
      },
      clock_time_get: (clock: number, _precision: bigint, ptr: number) => {
        const time = now(ctx, clock)
        if (time === undefined) return Errno.INVAL
        ctx.memory.u64(ptr, time)
        return Errno.SUCCESS
      },
      random_get: (ptr: number, rawLen: number) => {
        const len = unsigned(rawLen)
        for (let offset = 0; offset < len; offset += RANDOM_CHUNK) {
          const size = Math.min(RANDOM_CHUNK, len - offset)
          ctx.memory.bytes(unsigned(ptr) + offset, size).set(randomBytes(size))
        }
        return Errno.SUCCESS
      },
      proc_exit: (code: number) => {
        throw new WasiExit(code)
      }
    },
    ops: {
      * sched_yield () {
        yield * sleep(0)
        return Errno.SUCCESS
      },
      * poll_oneoff (inPtr: number, outPtr: number, count: number, eventCountPtr: number) {
        if (unsigned(count) === 0) return Errno.INVAL
        const subscriptions = readSubscriptions(ctx, unsigned(inPtr), unsigned(count))
        if (typeof subscriptions === 'number') return subscriptions
        yield * pollEvents(ctx, subscriptions, unsigned(outPtr), eventCountPtr)
        return Errno.SUCCESS
      }
    }
  }
}

/** A readable standard input: only it can make a program wait, files and output being always ready, as on POSIX. */
function isStdinRead (ctx: HostContext, sub: Subscription): boolean {
  const entry = sub.type === EventType.FD_READ ? ctx.fds.get(sub.fd) : undefined
  return entry?.kind === 'stdin' && !denies(entry, Rights.POLL_FD_READWRITE)
}

function errorOf (ctx: HostContext, sub: Subscription): number {
  if (sub.type === EventType.CLOCK) return Errno.SUCCESS
  const entry = ctx.fds.get(sub.fd)
  if (entry === undefined) return Errno.BADF
  return denies(entry, Rights.POLL_FD_READWRITE) ? Errno.NOTCAPABLE : Errno.SUCCESS
}

function * pollEvents (ctx: HostContext, subscriptions: readonly Subscription[], outPtr: number, eventCountPtr: number): Op<void> {
  const reads = subscriptions.filter((sub) => isStdinRead(ctx, sub))
  const clocks = subscriptions.filter((sub) => sub.type === EventType.CLOCK)
  const soonest = clocks.length === 0 ? undefined : clocks.reduce((min, sub) => sub.waitNs < min.waitNs ? sub : min)
  let ready = subscriptions.filter((sub) => !reads.includes(sub) && (sub.type !== EventType.CLOCK || sub.waitNs === 0n))
  const waitMs = ready.length > 0 ? 0 : soonest === undefined ? undefined : Number(soonest.waitNs / 1_000_000n)
  let input: Uint8Array | undefined
  if (reads.length > 0) {
    input = yield * waitStdin(waitMs)
    if (input !== undefined) ready = [...ready, ...reads]
  } else if (ready.length === 0 && waitMs !== undefined && waitMs > 0) {
    yield * sleep(waitMs)
  }
  if (ready.length === 0 && soonest !== undefined) ready = [soonest]
  ready.forEach((sub, index) => {
    const at = outPtr + index * EVENT_SIZE
    writeEvent(ctx, at, sub, errorOf(ctx, sub))
    if (reads.includes(sub) && input !== undefined) {
      ctx.memory.u64(at + 16, BigInt(input.length))
      ctx.memory.u16(at + 24, input.length === 0 ? EVENT_HANGUP : 0)
    }
  })
  ctx.memory.u32(eventCountPtr, ready.length)
}
