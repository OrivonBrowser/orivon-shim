// The support rows of `systemPreferences`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'What Linux has of the system\'s preferences'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('systemPreferences')('different', 'on once addListener removeListener off removeAllListeners', 'Listeners are kept; no event fires.', 'no event fires', { events: [] }),
  ...of('systemPreferences')('different', 'getAccentColor', 'Answers `\'\'`, as Electron does where the desktop has no accent colour.', 'always the empty colour'),
  ...of('systemPreferences')('works', 'getAnimationSettings', 'Follows the `prefers-reduced-motion` media query.', ''),
  ...of('systemPreferences')('inert', 'askForMediaAccess canPromptTouchID getColor getEffectiveAppearance getMediaAccessStatus getSystemColor getUserDefault isAeroGlassEnabled isDarkMode isHighContrastColorScheme isSwipeTrackingFromScrollEventsEnabled isTrustedAccessibilityClient postLocalNotification postNotification postWorkspaceNotification promptTouchID registerDefaults removeUserDefault setUserDefault subscribeLocalNotification subscribeNotification subscribeWorkspaceNotification unsubscribeLocalNotification unsubscribeNotification unsubscribeWorkspaceNotification', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', '', { level: 'full' }),
  ...of('systemPreferences')('inert', 'effectiveAppearance accessibilityDisplayShouldReduceTransparency', 'Reads `undefined`, as on ' +
    'Linux: macOS has it.', 'undefined, as on Linux', { level: 'full' }),
  ...of('systemPreferences')('inert', 'effectiveAppearance accessibilityDisplayShouldReduceTransparency', 'Reads `undefined`, as on ' +
    'Linux: macOS has it.', 'undefined, as on Linux', { level: 'full' }),
  ...of('systemPreferences')('inert', 'effectiveAppearance accessibilityDisplayShouldReduceTransparency', 'Reads `undefined`, as on ' +
    'Linux: macOS has it.', 'undefined, as on Linux', { level: 'full' })
]
