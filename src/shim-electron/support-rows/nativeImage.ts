// The support rows of `nativeImage`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'There is no native image'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('nativeImage', 'both')('throws', 'createEmpty createFromPath createFromBuffer createFromDataURL createFromBitmap createFromNamedImage',
    'Throw an error that names the function: there is no native image here. Use the page\'s own images.', 'throws: use the page\'s own images'),
  ...of('nativeImage', 'both')('rejects', 'createThumbnailFromPath', 'Rejects with an error that names it.', 'rejects by name')
]
