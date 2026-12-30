// The entry point of the Worker a WASIX program's kernel runs in when the page's child host starts it, bundled into
// runtime-wasix.generated.json. It holds the kernel and no Node module: runtime.ts carries the whole shim for a forked
// child or a thread, and every Worker parses all of its script before it runs a line.

import './early-globals.js'
import { told } from '../fs/outside.js'
import { sayOver } from './end-later.js'
import { carryFrom } from './origin-link.js'
import { consoleToParent } from './notes.js'
import { parentOf } from './parent.js'
import type { ToWorker } from './protocol.js'
import { Ahead, allGone, runThreaded } from './runtime-spawn-wasix.js'
import { installWindowPart } from './window-install.js'
import { startGuestWorker } from '../wasix/kernel/launch.js'
import { digestHere } from './site-bytes.js'
import { stamp } from '../wasix/stamp.js'

const scope = globalThis as unknown as {
  close: () => void
  postMessage: (message: unknown, transfer: Transferable[]) => void
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null
}
stamp('the kernel\'s Worker runs')
startGuestWorker()
installWindowPart()
const handlers: Array<(message: ToWorker) => void> = []
const parent = parentOf((message, transfer) => { scope.postMessage(message, transfer) }, (handler) => { handlers.push(handler) })
consoleToParent(parent.post)

let ahead: Ahead | undefined
let asked = false

/** Set where the page that started this program carries the app's channels to it (origin-link.ts): what it changes in the files is heard that way. */
let isLinks: ((message: ToWorker) => boolean) | undefined

scope.onmessage = (event) => {
  const message = event.data
  if (message.type !== 'ack' && message.type !== 'digest') told()
  if (isLinks?.(message) === true) return
  if (message.type === 'digest') {
    const { id } = message
    void digestHere(message.bytes).then((sha256) => { scope.postMessage({ type: 'digest', id, sha256 }, []) }, () => { scope.postMessage({ type: 'digest', id }, []) })
    return
  }
  if (message.type === 'prepare') {
    ahead = new Ahead(message.url, message.files, message.held, WebAssembly, message.archives)
    return
  }
  if (message.type === 'leave' && !asked) {
    void allGone().finally(() => { sayOver(scope) })
    return
  }
  if (message.type === 'spawn') asked = true
  if (message.type === 'spawn' && message.origin !== undefined) isLinks = carryFrom(message.origin, parent.post, false)
  if (message.type === 'spawn' && message.program.kind === 'threaded') void runThreaded(message, message.program, parent, WebAssembly, ahead).finally(() => { sayOver(scope) })
  else for (const handler of handlers) handler(message)
}
