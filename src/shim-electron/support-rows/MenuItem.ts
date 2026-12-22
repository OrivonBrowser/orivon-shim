// The support rows of `MenuItem`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'An item of a menu drawn in the page'

const ITEM = 'A click in a drawn menu, or its accelerator, toggles a checkbox or a radio item, then runs the role\'s action or else `click`, as ' +
  'in Electron.'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'MenuItem', `${ITEM} An \`icon\` is drawn where it has \`toDataURL\`.`, 'drawn in the page')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('MenuItem')('works', 'label enabled checked visible type submenu click', '', ''),
  ...each('MenuItem')('works', 'accelerator accessibilityLabel commandId icon id menu registerAccelerator role sublabel toolTip ' +
    'userAccelerator', 'Read as on Linux: `null` where the template gave no accelerator, icon or role, and `userAccelerator` is `null`.', ''),
  ...each('MenuItem')('inert', 'badge sharingItem', 'Reads `undefined`: Electron has it on macOS only.', '', { level: 'full' }),
  ...each('MenuItem')('works', 'accelerator accessibilityLabel commandId icon id menu registerAccelerator role sublabel toolTip ' +
    'userAccelerator', 'Read as on Linux: `null` where the template gave no accelerator, icon or role, and `userAccelerator` is `null`.', ''),
  ...each('MenuItem')('inert', 'badge sharingItem', 'Reads `undefined`: Electron has it on macOS only.', '', { level: 'full' }),
  ...each('MenuItem')('works', 'accelerator accessibilityLabel commandId icon id menu registerAccelerator role sublabel toolTip ' +
    'userAccelerator', 'Read as on Linux: `null` where the template gave no accelerator, icon or role, and `userAccelerator` is `null`.', ''),
  ...each('MenuItem')('inert', 'badge sharingItem', 'Reads `undefined`: Electron has it on macOS only.', '', { level: 'full' })
]
