// The per-origin limiter refuses a call before it runs, so asking again cannot repeat an effect. A program that
// starts with a burst of file and socket calls (loading its data files beside another one doing the same) would
// otherwise fail the first call past the bucket; the pauses total about five seconds, then the refusal is the
// call's own error. Shared by the asynchronous fs calls and the net calls that open a socket or a listener.
//
// The broker also words a port that is taken as `limit`, with `platformCode: 'EADDRINUSE'`. That is no busy
// limiter but the answer to the listen, and Node reports it in the turn the bind fails: a listen asks again only
// while the limiter is busy (retryLimitedListen), so a taken port is reported after one request.
//
// The broker also holds an origin to LIMITS.inFlightOperations calls at once, plus as many waiting, and refuses
// the rest. Node never refuses a file call for being one too many: libuv queues it. So the asynchronous fs calls
// also queue here, in order, under half that bound (fsQueue), and a program writing at full speed (a torrent
// client) waits where Node would wait instead of meeting a refusal its code never expects. Socket dials queue under
// a quarter of it (dialQueue): a dial holds its place until it connects or the broker's dial timeout passes, and a
// peer-to-peer program starts many. One the program destroys is abandoned at once (ADR-0071) and frees its place.
//
// The asynchronous fs calls that the limiter refuses ask again through one line for the whole realm (retryLimitedInLine),
// not each on its own pauses: with many refused at once, the ones that have waited longest ask least often and the ones
// just refused take every call the budget admits, so a call could outlast its retries while the budget kept admitting
// others. In the line they ask in the order they were refused, one at a time.

import { LIMITS } from '../contracts/limits.js'

export const LIMIT_RETRY_DELAYS_MS = [10, 25, 50, 100, 200, 200, 200, 400, 400, 400, 800, 800, 800] as const

export function isLimit (error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'limit'
}

/** A `limit` that no wait ends: a full disk, the storage quota, or a size no call may pass. */
export function isLasting (error: unknown): boolean {
  if (!isLimit(error)) return false
  const { message, platformCode } = error as { message?: unknown, platformCode?: unknown }
  return platformCode === 'ENOSPC' || /storage quota|quota exceeded|synchronous (read|write) size cap|too many entries/.test(String(message))
}

/** A `limit` worth asking again: the call budget, a full queue, or room another call may give back. */
const isPassing = (error: unknown): boolean => isLimit(error) && !isLasting(error)

const delay = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** A refusal that says the port asked for is taken: the broker's answer to a listen or a bind, as Node's EADDRINUSE is. */
export function isTakenPort (error: unknown): boolean {
  return isLimit(error) && (error as { platformCode?: unknown }).platformCode === 'EADDRINUSE'
}

/** What the maker of a dial is told of it: `asked` each time the browser is asked, `refused` when the limiter turns that ask away. */
export interface DialWatch { readonly asked: () => void, readonly refused: () => void }

/** The watch of a dial, by the signal the dial is made with. */
export const dialWatches = new WeakMap<AbortSignal, DialWatch>()

/** A dial, asked again as a listen is; whoever watches `signal` is told of each ask and each refusal. */
export async function retryLimitedDial<T> (signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  const watch = signal === undefined ? undefined : dialWatches.get(signal)
  return await retryLimitedListen(async () => {
    watch?.asked()
    try {
      return await run()
    } catch (error) {
      if (isLimit(error)) watch?.refused()
      throw error
    }
  })
}

/** `run`, asked again while `busy` says its refusal is the limiter's; any other error, or the last refusal, is thrown as it came. */
async function retryWhile<T> (run: () => Promise<T>, busy: (error: unknown) => boolean, pause: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      const wait = LIMIT_RETRY_DELAYS_MS[attempt]
      if (wait === undefined || !busy(error)) throw error
      await pause(wait)
    }
  }
}

/** `run`, asked again while the limiter refuses it; any other error, or the last refusal, is thrown as it came. */
export async function retryLimited<T> (run: () => Promise<T>, pause: (ms: number) => Promise<void> = delay): Promise<T> {
  return await retryWhile(run, isPassing, pause)
}

/** A listen, asked again while the limiter refuses it. A taken port is thrown at once: it is the answer, not a busy limiter. */
export async function retryLimitedListen<T> (run: () => Promise<T>, pause: (ms: number) => Promise<void> = delay): Promise<T> {
  return await retryWhile(run, (error) => isLimit(error) && !isTakenPort(error), pause)
}

/**
 * How long a call started in the line may stay unanswered before it counts as admitted. The limiter refuses before anything
 * runs, so a refusal comes back as fast as any answer does; a call still running after this has been let in (a large read
 * is one), and the line goes on to the next call instead of waiting for it.
 */
export const ADMITTED_AFTER_MS = 25

/** The refused fs calls of this realm, one asking at a time in the order they were refused. */
const refusedLine = createCallQueue(1)

/** When a call last went through every pause and was still refused: the limiter is stuck, not busy. */
let lastGaveUp = 0

/** What starting a call in the line came to: the limiter refused it, it answered, or it is still running (admitted). */
type Started<T> = { readonly refusal: unknown } | { readonly value: T } | { readonly running: Promise<T> }

async function started<T> (run: () => Promise<T>): Promise<Started<T>> {
  let call: Promise<T>
  try {
    call = run()
  } catch (error) {
    call = Promise.reject(error)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const admitted = new Promise<'running'>((resolve) => { timer = setTimeout(() => { resolve('running') }, ADMITTED_AFTER_MS) })
  try {
    const verdict = await Promise.race([call.then((value) => ({ value }), (error: unknown) => ({ error })), admitted])
    if (verdict === 'running') return { running: call }
    if (!('error' in verdict)) return verdict
    if (isPassing(verdict.error)) return { refusal: verdict.error }
    throw verdict.error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `run`, asked again while the limiter refuses it, through the realm's one line. The first ask is made at once; a call
 * refused takes its place in the line, and in its turn pauses as `retryLimited` does (10 ms growing to 800 ms, thirteen
 * retries) and asks. A turn ends when its ask is refused for good, answered, or has run past `ADMITTED_AFTER_MS` (it is let
 * in: it finishes outside the line, and is asked again, back in the line, if it comes back refused after all). When a call
 * has been refused through every pause the limiter is stuck, and the calls that were refused before it ask once more, with no
 * pause, and fail with their refusal: the last of many does not wait out thirteen pauses of its own after the others.
 * `wanted` runs at the start of a turn and before each ask; throwing from it gives the turn back and fails the call with
 * what it threw. `run` must not call back into the line (`guarded`): the call it makes would wait for the turn that waits for it.
 */
export async function retryLimitedInLine<T> (run: () => Promise<T>, pause: (ms: number) => Promise<void> = delay, wanted?: () => void): Promise<T> {
  let refusal: unknown
  try {
    return await run()
  } catch (error) {
    if (!isPassing(error)) throw error
    refusal = error
  }
  const refusedAt = Date.now()
  let retries = 0
  for (;;) {
    const turn = await refusedLine(async (): Promise<Started<T>> => {
      wanted?.()
      for (;;) {
        const wait = LIMIT_RETRY_DELAYS_MS[retries]
        if (wait === undefined) {
          lastGaveUp = Date.now()
          throw refusal
        }
        const hurried = lastGaveUp >= refusedAt
        if (!hurried) await pause(wait)
        wanted?.()
        retries += 1
        const attempt = await started(run)
        if (!('refusal' in attempt)) return attempt
        refusal = attempt.refusal
        if (hurried) throw refusal
      }
    })
    if ('value' in turn) return turn.value
    if (!('running' in turn)) throw refusal
    try {
      return await turn.running
    } catch (error) {
      if (!isPassing(error)) throw error
      refusal = error
    }
  }
}

/** Runs each call once fewer than `max` are running, in the order they were asked; the rest wait without limit. */
export function createCallQueue (max: number): <T>(run: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: Array<() => void> = []
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running < max) running += 1
    // A finishing call hands its place straight to the next one, so a newcomer cannot take it between the two.
    else await new Promise<void>((resolve) => { waiting.push(resolve) })
    try {
      return await run()
    } finally {
      const next = waiting.shift()
      if (next === undefined) running -= 1
      else next()
    }
  }
}

/** The asynchronous fs calls of this realm, kept to half the broker's per-origin bound so net calls and other realms keep room. */
export const fsQueue = createCallQueue(Math.floor(LIMITS.inFlightOperations / 2))

/**
 * The calls of the store the shim keeps for itself (fs/link-store.ts), beside the others: a file call that holds a place in
 * `fsQueue` may have to ask the store where its name leads, and would wait for itself if both stood in one line.
 */
export const storeQueue = createCallQueue(Math.floor(LIMITS.inFlightOperations / 8))

/** This realm's socket dials (net.Socket#connect), kept to a quarter of the same bound. */
export const dialQueue = createCallQueue(Math.floor(LIMITS.inFlightOperations / 4))
