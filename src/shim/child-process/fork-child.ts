// `_forkChild(fd, serializationMode)`: what Node runs in a child it started with
// a channel, to open the channel over descriptor `fd`. A descriptor here is no
// pipe, so what follows is what Node does with one that is not: `process` gets
// the channel's members, and each send fails `EBADF`.

import { codedError } from '../node-errors.js'
import { receivedText } from '../arg-errors.js'

type Callback = (error: Error | null) => void

export function _forkChild (fd: unknown, serializationMode: unknown): void {
  if (serializationMode !== 'json' && serializationMode !== 'advanced') {
    throw new TypeError("Cannot destructure property 'initMessageChannel' of 'serialization[serializationMode]' as it is undefined.")
  }
  const proc = (globalThis as unknown as { process: Record<string, unknown> & { emit: (event: string, value?: unknown) => unknown, nextTick: (run: () => void) => void } }).process
  const channel = { _events: {}, _eventsCount: 0, _maxListeners: undefined, ref () {}, unref () {} }
  const send = function send (message: unknown, handle?: unknown, options?: unknown, done?: unknown): boolean {
    if (message === undefined) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "message" argument must be specified')
    if (message !== null && !['string', 'object', 'number', 'boolean'].includes(typeof message)) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "message" argument must be one of type string, object, number, or boolean. ${receivedText(message)}`)
    }
    const callback = [handle, options, done].find((arg): arg is Callback => typeof arg === 'function')
    const connected = proc.connected === true
    const error = connected
      ? Object.assign(new Error('write EBADF'), { errno: -9, code: 'EBADF', syscall: 'write' })
      : codedError(Error, 'ERR_IPC_CHANNEL_CLOSED', 'Channel closed')
    proc.nextTick(() => { if (callback === undefined) proc.emit('error', error); else callback(error) })
    return connected
  }
  const close = function disconnect (): void {
    proc.connected = false
    proc.nextTick(() => { proc.channel = null; proc.emit('disconnect') })
  }
  Object.assign(proc, {
    channel,
    _handleQueue: null,
    _pendingMessage: null,
    send,
    _send: send,
    connected: true,
    disconnect: () => {
      if (proc.connected !== true) { proc.emit('error', codedError(Error, 'ERR_IPC_DISCONNECTED', 'IPC channel is already disconnected')); return }
      close()
    },
    _disconnect: close
  })
}
