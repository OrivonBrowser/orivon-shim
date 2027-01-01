// The support rows of `sharedTexture`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Textures shared between processes'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('sharedTexture')('throws', 'importSharedTexture subtle.importSharedTexture subtle.finishTransferSharedTexture', 'Throw an error that names the function: a page shares no GPU texture with another process.', 'throws: no shared GPU texture', { limit: 'A page cannot share a GPU texture with another process.', fix: 'browser' }),
  ...of('sharedTexture')('rejects', 'sendSharedTexture', 'Rejects with an error that names it: a page shares no GPU texture with another process.', 'rejects: no shared GPU texture', { limit: 'A page cannot share a GPU texture with another process.', fix: 'browser' })
]
