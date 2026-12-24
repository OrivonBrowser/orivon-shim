import { ARENA } from '../../arena/layout.js'

/** Wakes who waits on the futex at `address`, which may be in the arena. */
export function wakeFutex (memory: WebAssembly.Memory, arena: WebAssembly.Memory | undefined, address: number | undefined): boolean {
  if (address === undefined || address % 4 !== 0) return false
  const shared = address >= ARENA
  if (shared && arena === undefined) return false
  const { buffer } = shared ? arena as WebAssembly.Memory : memory
  const at = shared ? address - ARENA : address
  if (at >= buffer.byteLength) return false
  Atomics.notify(new Int32Array(buffer), at / 4)
  return true
}
