// The support rows of `ImageView`.

import { each, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A view that shows an image'

/** The row of the export itself. */
export const OWN: readonly SupportRow[] = [
  ...of('')('different', 'ImageView', 'A `View` that draws the image given to `setImage`: at its own size in points, in the middle of the view and ' +
    'cut off at its edges, as Electron does.', 'drawn over the tab\'s page')
]

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...each('ImageView')('different', 'setImage', 'Draws the `nativeImage`, at the representation nearest the display\'s scale, when it is set and ' +
    'whenever the view moves or resizes. An empty image draws nothing.', 'drawn by the page')
]
