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

import { LIMITS } from '../contracts/limits.js'

export const LIMIT_RETRY_DELAYS_MS = [10, 25, 50, 100, 200, 200, 200, 400, 400, 400, 800, 800, 800] as const

export function isLimit (error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'limit'
}

const delay = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** A refusal that says the port asked for is taken: the broker's answer to a listen or a bind, as Node's EADDRINUSE is. */
export function isTakenPort (error: unknown): boolean {
  return isLimit(error) && (error as { platformCode?: unknown }).platformCode === 'EADDRINUSE'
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
  return await retryWhile(run, isLimit, pause)
}

/** A listen, asked again while the limiter refuses it. A taken port is thrown at once: it is the answer, not a busy limiter. */
export async function retryLimitedListen<T> (run: () => Promise<T>, pause: (ms: number) => Promise<void> = delay): Promise<T> {
  return await retryWhile(run, (error) => isLimit(error) && !isTakenPort(error), pause)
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

/** This realm's socket dials (net.Socket#connect), kept to a quarter of the same bound. */
export const dialQueue = createCallQueue(Math.floor(LIMITS.inFlightOperations / 4))
