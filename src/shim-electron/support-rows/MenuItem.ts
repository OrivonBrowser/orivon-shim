// The support rows of `MenuItem`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'An item of a menu that is never shown'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'MenuItem', 'An item keeps what it was given. No menu is shown, so nothing calls its `click`.', 'kept and never shown')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('MenuItem')('different', 'label enabled checked visible type submenu click',
    'Kept as given, with `enabled`, `visible` and `checked` to set, as are `id`, `role`, `accelerator` and the rest of the template. No menu is ' +
    'shown, so nothing calls `click`; a `role` does nothing and gives the item no label or submenu of its own.',
    'kept; nothing calls click')
]
