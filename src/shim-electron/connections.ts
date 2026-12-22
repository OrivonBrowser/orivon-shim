// The requests the shim's client has in flight in one session, which `session.closeAllConnections` closes.
//
// Each request of the client (`client-fetch.ts`) is noted here from the moment it is asked for
// until it is closed, its answer read whole or not. Closing them all fails each request still in flight as Chromium
// fails one whose connection the session closed (`net::ERR_ABORTED`), before or while its answer comes. A connection the
// agent keeps idle after an answer is its own to close.

export interface Connections {
  /** Notes a connection that `close` closes, and answers what to call once it is closed. */
  open: (close: (error: Error) => void) => () => void
  /** Closes every connection open now, and resolves once each is closed. */
  closeAll: () => Promise<void>
}

/** The error a request fails with when its session closes its connection. */
export function closedByTheSession (): Error {
  return Object.assign(new Error('the session closed its connections'), { netError: 'net::ERR_ABORTED' })
}

export function createConnections (): Connections {
  const live = new Set<{ readonly close: (error: Error) => void, readonly closed: Promise<void> }>()
  return {
    open: (close) => {
      let done = (): void => {}
      const entry = { close, closed: new Promise<void>((resolve) => { done = resolve }) }
      live.add(entry)
      return () => {
        live.delete(entry)
        done()
      }
    },
    closeAll: async () => {
      const now = [...live]
      for (const entry of now) entry.close(closedByTheSession())
      await Promise.all(now.map(async (entry) => { await entry.closed }))
    }
  }
}
