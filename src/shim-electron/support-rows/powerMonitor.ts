// The support rows of `powerMonitor`.

import { ELSEWHERE, LISTEN, of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Sleep, idle time and the battery, as a page can tell them'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('powerMonitor')('different', LISTEN, '`suspend` and `resume` fire, one after the other once the computer has woken, read from a jump of the clock ' +
    'past 30 seconds while the page runs. No other event fires, as the rest are macOS and Windows ones or `shutdown`, which a tab is not told of.', 'suspend and resume fire after a sleep', { events: ['suspend', 'resume'], level: 'partial', limit: 'Only `suspend` and `resume` fire, both after the computer has woken: `shutdown` never does.', fix: 'core' }),
  ...of('powerMonitor')('different', 'isOnBatteryPower', 'Reads the page\'s battery: `false` until it has answered, a moment after the page starts.',
    'reads the page\'s battery'),
  ...of('powerMonitor')('different', 'getSystemIdleTime getSystemIdleState', 'Count from the last pointer or key event of the tab\'s page, so the person ' +
    'working in another program counts as idle and the state is never `locked`, until they allow the site to know whether they are idle, asked ' +
    'at the first such call that follows a click. From then the system says, a moment after the call that started it: a time from one minute up ' +
    'is within a minute of the system\'s, `locked` is answered, and a shorter idle time still counts input in the app.', 'counts input in the app, unless idle detection is allowed', { level: 'partial', limit: 'To protect the person, idle time counts only input in the tab until they allow more, and under a minute it counts only input in the app.', fix: 'rule' }),
  ...of('powerMonitor')('inert', 'getCurrentThermalState', 'Answers `unknown`, as on Linux.', 'always unknown', { returns: 'unknown', ...ELSEWHERE }),
  ...of('powerMonitor')('different', 'onBatteryPower', 'Reads the page\'s battery: `false` until it has answered, a moment after the page ' +
    'starts.', 'from the page\'s battery')
]
