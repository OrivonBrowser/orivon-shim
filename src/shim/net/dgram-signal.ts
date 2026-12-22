// `createSocket({ signal })`: aborting closes the socket, as in Node 24.

import type { EventEmitter } from 'events'
import { invalidProperty } from '../arg-errors.js'

export function abortSignalListener (socket: EventEmitter & { close: () => unknown }, signal: unknown): void {
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal)) {
    throw invalidProperty('options.signal', 'an instance of AbortSignal', signal)
  }
  const abort = signal as AbortSignal
  const close = (): void => {
    try { socket.close() } catch { /* closed already */ }
  }
  if (abort.aborted) { close(); return }
  abort.addEventListener('abort', close, { once: true })
  socket.once('close', () => { abort.removeEventListener('abort', close) })
}
