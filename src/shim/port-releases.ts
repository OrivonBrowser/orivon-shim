// The ports this realm is letting go of, so a listen or bind on one of them reaches the broker only once the broker
// has let it go. Node frees a port in the close() call itself, so `listen(8080)`, `close()`, `listen(8080)` in one
// turn (React's Strict Mode runs an effect, its cleanup and the effect again) ends with the second listen bound. Here
// a close is a request to the broker, and so is the listen it may still be waiting on: the broker holds the port
// from the moment a listen arrives until the close of its handle is answered, and a listen sent before that is
// refused as `EADDRINUSE`. So each close records its release here, and a listen or bind on that port waits for it.
//
// Kept by protocol and port number alone: a loopback and an every-interface bind on one port refuse each other, so
// a release at one scope holds up a listen at the other. A listen on another port, or on port 0, never waits. The
// entry of a port goes once its last release has settled, so the table holds only the releases under way. A release
// ends when the broker answers, and no timer decides it. The one timer is the warning of a wait that lasts: a listen
// or bind that has waited `WAIT_BEFORE_WARNING_MS` for a port says so once on the console, and the wait goes on.
//
// One table per realm: a page and each of its Workers have their own, as each has its own module instances.

export type PortKind = 'tcp' | 'udp'

/** How long a listen or bind waits for a release before it says so. */
export const WAIT_BEFORE_WARNING_MS = 3000

const underWay = new Map<string, Promise<void>>()
/** What holds each port up, in a sentence, where the release said more than that the broker has not answered its close. */
const reasons = new Map<string, string>()
/** The ports a wait has been warned of, until their last release settles. */
const warned = new Set<string>()

const ignore = (): void => {}

/**
 * Records that this realm is letting `port` go: `released` settles once the broker no longer holds it, whether the
 * close succeeded or not. Port 0 is never recorded: no listen asks for it by number. `why` says, for a warning, what
 * the release is waiting for, where it is more than the broker's answer to the close.
 */
export function releasingPort (kind: PortKind, port: number, released: Promise<unknown>, why?: string): void {
  if (port === 0) return
  const key = `${kind}:${port}`
  const before = underWay.get(key)
  const settled = released.then(ignore, ignore)
  const tail = before === undefined ? settled : Promise.all([before, settled]).then(ignore)
  underWay.set(key, tail)
  if (why !== undefined) reasons.set(key, why)
  void tail.then(() => {
    if (underWay.get(key) !== tail) return
    underWay.delete(key)
    reasons.delete(key)
    warned.delete(key)
  })
}

/** The console line of a listen or bind that has waited for `port` to be let go. */
function waitingWords (kind: PortKind, port: number, why: string | undefined): string {
  const [action, protocol, holder] = kind === 'tcp' ? ['listen', 'TCP', 'server'] : ['bind', 'UDP', 'socket']
  return `orivon-node-shim: a ${action} on ${protocol} port ${String(port)} has waited ${String(WAIT_BEFORE_WARNING_MS / 1000)} seconds for the ${holder} ` +
    `that held it to let go of it. ${why ?? 'The browser has not answered its close yet.'}`
}

/** Says once, on the console, that a listen or bind has waited a few seconds for `key`; the timer ends with the wait. */
function warnIfItLasts (kind: PortKind, port: number, key: string, wait: Promise<void>): void {
  warned.add(key)
  const timer = setTimeout(() => { console.warn(waitingWords(kind, port, reasons.get(key))) }, WAIT_BEFORE_WARNING_MS)
  void wait.then(() => { clearTimeout(timer) })
}

/**
 * What a listen or bind on `port` waits for: every release of it recorded so far, in one promise. `undefined` when
 * none is under way, so the caller asks the broker in this same turn, as before. Listens that wait on one port
 * resume in the order they asked. A wait that lasts `WAIT_BEFORE_WARNING_MS` is said once, whoever else waits on the port.
 */
export function portReleased (kind: PortKind, port: number): Promise<void> | undefined {
  if (port === 0) return undefined
  const key = `${kind}:${port}`
  const wait = underWay.get(key)
  if (wait !== undefined && !warned.has(key)) warnIfItLasts(kind, port, key, wait)
  return wait
}

/** How many ports have a release under way in this realm. */
export function releasesUnderWay (): number {
  return underWay.size
}
