// The script of a guest's Worker: says it is ready, then runs one thread for each `run` it is sent, one at a time.

import { collectNow, collectSoon } from '../collect.js'
import type { FromGuest, ToGuest } from '../messages.js'
import { runGuest } from './enter.js'

const scope = globalThis as unknown as {
  self: { onmessage: ((event: { data: ToGuest }) => void) | null, postMessage: (message: FromGuest) => void }
}
const worker = scope.self
const post = (message: FromGuest): void => { worker.postMessage(message) }

worker.onmessage = ({ data }) => {
  if (data.type === 'collect') (data.now ? collectNow : collectSoon)()
  else void runGuest(data, post, WebAssembly)
}
post({ type: 'ready' })
