// The objects that must never be transferred, as Node's `worker_threads.markAsUntransferable` records them, and the
// refusal Node gives when one is named in a transfer list. The Buffer allocation pool is one (`polyfills/buffer-node.ts`
// marks each pool it cuts), so a transfer of a pooled Buffer's `.buffer` is refused here as it is in Node, rather than
// emptying the memory every other Buffer of the pool shares. A leaf module: the `worker_threads` polyfill, the Buffer
// and the places a transfer list reaches the platform (`worker/node-port.ts`, `child-process/thread.ts`) all read it.

const marked = new WeakSet<object>()

/** Records `object` as not transferable; anything that is not an object is left alone. */
export function markAsUntransferable (object: unknown): void {
  if (typeof object === 'object' && object !== null) marked.add(object)
}

export function isMarkedAsUntransferable (object: unknown): boolean {
  return typeof object === 'object' && object !== null && marked.has(object)
}

/** Node's refusal of a transfer it cannot make: a `DOMException` named `DataCloneError`, code 25. */
function unsupportedTransfer (): DOMException {
  return new DOMException('Cannot transfer object of unsupported type.', 'DataCloneError')
}

/** Throws Node's `DataCloneError` when `transferList` names an object marked untransferable; the platform sees the list only after this. */
export function refuseUntransferable (transferList: readonly unknown[]): void {
  for (const item of transferList) {
    if (isMarkedAsUntransferable(item)) throw unsupportedTransfer()
  }
}
