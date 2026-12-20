// The shim answers as Node on Linux, whose default byte-stream buffer is 64 KiB; Node on Windows keeps 16 KiB
// (lib/internal/streams/state.js), and an object-mode stream's 16 is the same on every host. A test that compares the
// page's streams with the running Node's gives the host Node Linux's default while it runs, so on any host it holds the
// page to Node on Linux. On a Linux or macOS host it changes nothing.

import nodeStream from 'node:stream'

export const LINUX_DEFAULT_HIGH_WATER_MARK = 64 * 1024

/** Gives the host Node Linux's default byte-stream buffer, and answers a function that puts the host's own back (a `beforeAll` teardown). */
export function hostStreamsAsLinux (): () => void {
  const own = nodeStream.getDefaultHighWaterMark(false)
  nodeStream.setDefaultHighWaterMark(false, LINUX_DEFAULT_HIGH_WATER_MARK)
  return () => { nodeStream.setDefaultHighWaterMark(false, own) }
}
