// The order in which a tab's windows hear `focus` and `blur`. An app that reads the clipboard in its `focus` handler
// gets the new copy in Electron, so where a read is under way the event waits for it, briefly, and no `blur` or later
// `focus` passes one that waits.

/**
 * Whether a tab's page has the focus as a window has it. A browser can leave `document.hasFocus()` true on a tab the
 * person has switched away from, with no `blur`; no window out of sight has the focus.
 */
export function pageFocused (document: { hasFocus?: () => boolean, visibilityState?: string } | null | undefined): boolean {
  return document?.hasFocus?.() === true && document.visibilityState !== 'hidden'
}

/** The longest a `focus` waits. */
export const FOCUS_WAIT_MS = 150

interface Order {
  hold?: () => Promise<unknown> | undefined
  last?: Promise<void> | undefined
}

const ORDERS = new WeakMap<object, Order>()

function orderOf (realm: object): Order {
  let order = ORDERS.get(realm)
  if (order === undefined) ORDERS.set(realm, order = {})
  return order
}

/** Says what a `focus` in the tab `realm` waits for. */
export function holdFocus (realm: object, hold: () => Promise<unknown> | undefined): void {
  orderOf(realm).hold = hold
}

/** Delivers a window's `focus` or `blur`: at once, unless this one or an earlier one has something to wait for. */
export function inFocusOrder (realm: object, event: 'focus' | 'blur', deliver: () => void): void {
  const order = orderOf(realm)
  const wait = event === 'focus' ? order.hold?.() : undefined
  if (order.last === undefined && wait === undefined) { deliver(); return }
  const mine: Promise<void> = (order.last ?? Promise.resolve()).then(async () => { await wait }).then(deliver, deliver).finally(() => {
    if (order.last === mine) order.last = undefined
  })
  order.last = mine
}
