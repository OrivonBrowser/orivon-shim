// The support rows of `desktopCapturer`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Sharing a screen, a window or a tab'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('desktopCapturer')('different', 'getSources', 'Needs the `media` permission with `screen`. Opens Orivon\'s picker and answers with the one source the person chose, never a list; asked again before the app takes it, it answers that source with a fresh thumbnail. Video only.', 'opens Orivon\'s picker; answers one source', { permission: 'media.screen', level: 'partial', limit: 'To protect the person, the app gets only the one screen or window they pick, never a list of them, and no audio.', fix: 'rule' })
]
