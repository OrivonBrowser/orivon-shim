// The Web Worker that makes the threads of a page that waits (page-wait.ts). A Web Worker starts only through the event
// loop of the realm that made it, which a waiting page never turns. This one's loop is never held, so a thread it makes
// runs while the page spins, however many the page makes in one turn and however soon after its last wait. From the first
// thread on it keeps one Worker started ahead, so the next has only its own module left to load; not before, since that
// takes a processor from a page that starts, and most pages that may wait never start a thread. The page holds each as a `LinkedWorker`
// (linked-worker.ts).
//
// It is a script of a few lines and not the runtime, which would be read and compiled once more to relay messages.

/** What the page sends it: the runtime's address first, which it answers, then a link for each thread. */
export type ToThreadMaker = { readonly url: string, readonly missing?: string | undefined } | { readonly link: MessagePort }

export const THREAD_MAKER = `
let url, missing, ahead
const prepare = () => {
  const made = {}
  try {
    made.worker = new Worker(url, { type: 'module', name: 'WorkerThread' })
    made.worker.onerror = (event) => { event.preventDefault(); made.failed = event.message || missing || '' }
  } catch (error) {
    made.failed = String((error && error.message) || error)
  }
  return made
}
self.onmessage = ({ data }) => {
  if (data.url !== undefined) {
    url = data.url
    missing = data.missing
    self.postMessage('ready')
    return
  }
  const { worker, failed } = ahead ?? prepare()
  const { link } = data
  ahead = prepare()
  const report = (message) => { link.postMessage({ type: 'error', message }) }
  if (failed !== undefined) { report(failed); return }
  worker.onmessage = (event) => { link.postMessage({ type: 'message', data: event.data }, [...event.ports]) }
  worker.onerror = (event) => { event.preventDefault(); report(event.message || missing) }
  link.onmessage = (event) => {
    if (event.data.type === 'post') worker.postMessage(event.data.message, event.data.transfer)
    else { worker.terminate(); link.close() }
  }
}
`

/** `missing`: what a thread whose script did not load is failed with, where the browser gives no reason. */
export function startThreadMaker (runtimeUrl: string, missing?: string): Worker {
  const address = URL.createObjectURL(new Blob([THREAD_MAKER], { type: 'text/javascript' }))
  const worker = new Worker(address, { name: 'orivon-thread-maker' })
  worker.postMessage({ url: runtimeUrl, ...(missing === undefined ? {} : { missing }) } satisfies ToThreadMaker)
  return worker
}
