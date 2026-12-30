// The script of a guest's Worker: says it is ready, then runs one thread for each `run` it is sent, one at a time.

import { says } from '../channel.js'
import { collectNow, collectSoon } from '../collect.js'
import type { FromGuest, ToGuest } from '../messages.js'
import { runGuest } from './enter.js'
import { keptStacks } from './local/kept-stacks.js'

const scope = globalThis as unknown as {
  self: { onmessage: ((event: { data: ToGuest }) => void) | null, postMessage: (message: FromGuest) => void }
}
const worker = scope.self
/** The channel of the thread that runs here, or ran last. */
let channel: SharedArrayBuffer | undefined
const post = (message: FromGuest): void => {
  if (channel !== undefined && (message.type === 'note' || message.type === 'fault')) says(channel)
  worker.postMessage(message)
}

console.warn = (text: unknown) => { post({ type: 'note', text: String(text) }) }

worker.onmessage = ({ data }) => {
  if (data.type === 'collect') {
    if (keptStacks.share.tight) keptStacks.letGo()
    if (data.now) collectNow(); else collectSoon(keptStacks.share)
  } else if (data.type === 'hold') {
    void navigator.locks.request(data.name, async () => { await new Promise(() => {}) }).catch(() => {})
    post({ type: 'holds' })
  } else {
    ;({ channel } = data)
    // What fails while a failure is told (no stack is left, say) is told once that stack is gone: a thread nobody hears of never ends.
    runGuest(data, post, WebAssembly).catch((error: unknown) => {
      const { message, stack } = error as Partial<Error>
      post({ type: 'idle', trap: { message: String(message ?? error), stack: String(stack ?? '') } })
    })
  }
}
post({ type: 'ready' })
