// The port an outgoing connection leaves from (`localPort` of `orivon.net.connect`), for the WASI hosts whose programs
// bind before they connect: the one bound where the browser will use it, else one of the system's.

/** The lowest port a page may connect from. */
const LEAST_FROM = 1024

/** `localPort` on `connect`: the port the program bound is the one its peer sees. Below the least, the browser picks one. */
export const fromPort = (port: number | undefined): { readonly localPort?: number } =>
  port === undefined || port < LEAST_FROM ? {} : { localPort: port }

/** Through a proxy or a tunnel no port is the program's to choose, and asking for one is refused. */
export const portDenied = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'denied'

/** The port is held, or a connection from it to that destination closed moments ago (`EADDRINUSE`). */
export const portTaken = (error: unknown): boolean => (error as { platformCode?: unknown } | null)?.platformCode === 'EADDRINUSE'

/**
 * `connect` from `port`, and again with none where `unusable` says the port is why it failed. A browser without the
 * option ignores it.
 */
export async function connectFromPort<T> (port: number | undefined, connect: (from: { readonly localPort?: number }) => Promise<T>, unusable: (error: unknown) => boolean = portDenied): Promise<T> {
  const from = fromPort(port)
  return await connect(from).catch(async (error: unknown) => {
    if (from.localPort !== undefined && unusable(error)) return await connect({})
    throw error
  })
}
