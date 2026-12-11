// The ports this realm is letting go of, so a listen or bind on one of them reaches the broker only once the broker
// has let it go. Node frees a port in the close() call itself, so `listen(8080)`, `close()`, `listen(8080)` in one
// turn (React's Strict Mode runs an effect, its cleanup and the effect again) ends with the second listen bound. Here
// a close is a request to the broker, and so is the listen it may still be waiting on: the broker holds the port
// from the moment a listen arrives until the close of its handle is answered, and a listen sent before that is
// refused as `EADDRINUSE`. So each close records its release here, and a listen or bind on that port waits for it.
//
// Kept by protocol and port number alone: a loopback and an every-interface bind on one port refuse each other, so
// a release at one scope holds up a listen at the other. A listen on another port, or on port 0, never waits. The
// entry of a port goes once its last release has settled, so the table holds only the releases under way, and no
// timer runs: a release ends when the broker answers.
//
// One table per realm: a page and each of its Workers have their own, as each has its own module instances.

export type PortKind = 'tcp' | 'udp'

const underWay = new Map<string, Promise<void>>()

const ignore = (): void => {}

/**
 * Records that this realm is letting `port` go: `released` settles once the broker no longer holds it, whether the
 * close succeeded or not. Port 0 is never recorded: no listen asks for it by number.
 */
export function releasingPort (kind: PortKind, port: number, released: Promise<unknown>): void {
  if (port === 0) return
  const key = `${kind}:${port}`
  const before = underWay.get(key)
  const settled = released.then(ignore, ignore)
  const tail = before === undefined ? settled : Promise.all([before, settled]).then(ignore)
  underWay.set(key, tail)
  void tail.then(() => { if (underWay.get(key) === tail) underWay.delete(key) })
}

/**
 * What a listen or bind on `port` waits for: every release of it recorded so far, in one promise. `undefined` when
 * none is under way, so the caller asks the broker in this same turn, as before. Listens that wait on one port
 * resume in the order they asked.
 */
export function portReleased (kind: PortKind, port: number): Promise<void> | undefined {
  return port === 0 ? undefined : underWay.get(`${kind}:${port}`)
}

/** How many ports have a release under way in this realm. */
export function releasesUnderWay (): number {
  return underWay.size
}
