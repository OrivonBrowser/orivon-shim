// `new net.Socket({ onread: { buffer, callback } })`: what the socket reads is copied into the program's buffer and
// given to `callback(nread, buffer)` with the socket as `this`, in pieces no longer than the buffer, with no 'data' event. A callback that answers
// `false` stops the reading until `resume()`.

export interface OnReadOption {
  readonly buffer: Uint8Array | (() => Uint8Array)
  readonly callback: (nread: number, buffer: Uint8Array) => unknown
}

/** The option as Node takes it: anything else in its place is ignored. */
export function onReadOption (value: unknown): OnReadOption | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const { buffer, callback } = value as { buffer?: unknown, callback?: unknown }
  if (!(buffer instanceof Uint8Array) && typeof buffer !== 'function') return undefined
  return typeof callback === 'function' ? value as OnReadOption : undefined
}

export class OnRead {
  private rest: Uint8Array | undefined
  /** The callback answered `false`, or the socket was paused: nothing is read until `resume()`. */
  stopped = false

  constructor (private readonly option: OnReadOption) {}

  get waiting (): boolean { return this.rest !== undefined }

  /** Gives `chunk`, or what an earlier call left, to the callback; answers whether to read on. */
  deliver (socket: object, chunk?: Uint8Array): boolean {
    let data = chunk ?? this.rest
    this.rest = undefined
    while (data !== undefined && data.length > 0) {
      // A destroyed socket gives nothing more, what was already read included.
      if ((socket as { destroyed?: boolean }).destroyed === true) return false
      if (this.stopped) { this.rest = data; return false }
      const { buffer, callback } = this.option
      const into = typeof buffer === 'function' ? buffer() : buffer
      const length = Math.min(into.length, data.length)
      into.set(data.subarray(0, length))
      data = data.length > length ? data.subarray(length) : undefined
      if (callback.call(socket, length, into) === false) this.stopped = true
    }
    return !this.stopped
  }
}
