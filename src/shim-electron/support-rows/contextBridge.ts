// The support rows of `contextBridge`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The preload\'s API'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('contextBridge', 'renderer')('works', 'exposeInMainWorld', 'Assigns the API itself to `window[key]` before the page\'s own code runs: the page receives the same objects, live and unfrozen, not copies.', 'no context isolation: the page gets live objects', { level: 'partial', limit: 'There is no context isolation: the page\'s own code receives the live objects and can change them.', fix: 'browser' }),
  ...of('contextBridge', 'renderer')('different', 'exposeInIsolatedWorld', 'Does what `exposeInMainWorld` does, whatever the world id: there is ' +
    'one world, so the API is on the page\'s `window` and the bridge keeps nothing from the page.', 'the API is on the page\'s window; nothing is isolated', { level: 'partial', limit: 'There is no context isolation: the page\'s own code receives the live objects and can change them.', fix: 'browser' }),
  ...of('contextBridge', 'renderer')('different', 'executeInMainWorld', 'Runs `func`\'s source in the page\'s global scope with a copy of `args`, ' +
    'and answers what it returns as it is, not a copy. A page whose policy forbids `eval` runs the function itself.', 'runs in the page\'s one world')
]
