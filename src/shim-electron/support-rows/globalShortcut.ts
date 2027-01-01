// The support rows of `globalShortcut`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Keys that work in every program'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('globalShortcut')('inert', 'register isRegistered', 'Answer `false`, as Electron\'s do for a key another program holds: a tab cannot take ' +
    'keys from other apps, so nothing is registered and the callback is never called. A page hears keys while it has the focus, through its own ' +
    '`keydown`.', 'always false: a tab cannot take keys from other apps', { returns: false, limit: 'No system-wide shortcut can be registered: a key is heard only while the page has the focus.', fix: 'browser' }),
  ...of('globalShortcut')('inert', 'registerAll unregister unregisterAll setSuspended', 'Do nothing: no key is registered, so no callback is ' +
    'called and none is left to unregister or suspend.', 'does nothing: a tab cannot take keys from other apps', { limit: 'No system-wide shortcut can be registered: a key is heard only while the page has the focus.', fix: 'browser' }),
  ...of('globalShortcut')('inert', 'isSuspended', 'Answers `false`: nothing is registered, so nothing is suspended.', 'always false', { returns: false, limit: 'No system-wide shortcut can be registered: a key is heard only while the page has the focus.', fix: 'browser' })
]
