// The support rows of `powerMonitor`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'A page is not told about power'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('powerMonitor')('partial', LISTEN, 'A listener is kept and never called: a page is not told when the computer sleeps, wakes, locks or changes ' +
    'its power source.', 'kept and never called', { events: [] }),
  ...of('powerMonitor')('inert', 'isOnBatteryPower', 'Answers `false`.', 'always false', { returns: false }),
  ...of('powerMonitor')('inert', 'getSystemIdleTime', 'Answers `0`.', 'always 0', { returns: 0 }),
  ...of('powerMonitor')('inert', 'getSystemIdleState', 'Answers `active`.', 'always active', { returns: 'active' }),
  ...of('powerMonitor')('inert', 'getCurrentThermalState', 'Answers `unknown`.', 'always unknown', { returns: 'unknown' })
]
