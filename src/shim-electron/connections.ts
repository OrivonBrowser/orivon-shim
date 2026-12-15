// The connections the shim's client holds open in one session, which `session.closeAllConnections` closes.
//
// The client opens one connection per request (`client-fetch.ts`) and notes it here from the moment it is asked for
// until it is closed, its answer read whole or not. Closing them all fails each request still in flight as Chromium
// fails one whose connection the session closed (`net::ERR_ABORTED`), before or while its answer comes.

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
