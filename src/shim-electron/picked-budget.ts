// What the held picks of a realm (picked-sync.ts) may cost: the bytes kept of all of them together, the one used
// longest ago let go first, and how long the site's call budget is waited for while a pick is read.

/** A held file. While `pinned`, a write of its bytes has not been made yet, and they stay. */
export interface Kept {
  data: Uint8Array | undefined
  pinned?: boolean
}

/** By the node, oldest use first, with the bytes its room takes. */
const kept = new Map<Kept, number>()
let total = 0

export const heldBytes = (): number => total

export function release (node: Kept): void {
  total -= kept.get(node) ?? 0
  kept.delete(node)
  node.data = undefined
}

/** Counts what `node` holds now, as the last used, and lets the oldest go while all together pass `limit`. */
export function account (node: Kept, limit: number): void {
  total -= kept.get(node) ?? 0
  kept.delete(node)
  if (node.data === undefined) return
  kept.set(node, node.data.length)
  total += node.data.length
  for (const other of kept.keys()) {
    if (total <= limit) break
    if (other !== node && other.pinned !== true) release(other)
  }
}

export function touch (node: Kept): void {
  const bytes = kept.get(node)
  if (bytes === undefined) return
  kept.delete(node)
  kept.set(node, bytes)
}

/** The waiting one pick's reading may do for the call budget: once it is over, nothing more is asked. */
export interface Patience { readonly until: number, spent: boolean }

export const patience = (ms: number): Patience => ({ until: Date.now() + ms, spent: false })

/** The refusal of the call budget, which a wait ends; every other `limit` (a size, the quota) stays one. */
function isBusy (error: unknown): boolean {
  const failure = error as { code?: unknown, message?: unknown } | null
  return failure?.code === 'limit' && /too frequently/.test(String(failure.message))
}

export async function patiently<T> (waiting: Patience, run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (waiting.spent) throw Object.assign(new Error('the call budget is spent'), { code: 'limit' })
    try {
      return await run()
    } catch (error) {
      if (!isBusy(error)) throw error
      const pause = Math.min(1000, 50 * 2 ** attempt)
      if (Date.now() + pause > waiting.until) {
        waiting.spent = true
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, pause))
    }
  }
}
