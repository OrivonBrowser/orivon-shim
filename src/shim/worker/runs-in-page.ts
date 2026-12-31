// How many programs run in this page itself (`inPage`). Each of their file calls is carried out by the page, on a turn of its event
// loop: while the page's own code holds its thread they all stand still.
//
// Kept on `globalThis`: a page may have the shim in several bundles.

const KEY = Symbol.for('orivon.shim.runs-in-page')
const holder = globalThis as unknown as Record<symbol, number | undefined>

export const runsInPage = (): boolean => (holder[KEY] ?? 0) > 0

/** One more, until the answer is called. */
export function startsInPage (): () => void {
  holder[KEY] = (holder[KEY] ?? 0) + 1
  let over = false
  return () => {
    if (over) return
    over = true
    holder[KEY] = (holder[KEY] ?? 1) - 1
  }
}
