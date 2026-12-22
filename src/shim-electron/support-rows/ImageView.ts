// The support rows of `ImageView`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A view that shows an image'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('partial', 'ImageView', 'A `View` that draws no image.', 'draws no image')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('ImageView')('partial', 'setImage', 'Keeps nothing and draws nothing.', 'draws no image')
]
