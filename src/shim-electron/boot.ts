// The boot: the script the page of a built Electron app starts with. A build places it first in every page it
// lists, with one call after it, `__orivonElectronBoot(<config>)`. It is a classic script and it runs before any
// script of the page. It holds the page, its scripts and its load events; checks that the tab has `orivon`,
// `process` and the grant of the app's files, and leaves the page held where one is missing; writes the files the
// app packed; sets the Electron identity; loads the one shared runtime, then main. The page is let go when main
// loads its first window. `boot-contract.ts` is the config it is given, and `seams.ts` says how what it starts
// fits together.

import { refuse } from './errors.js'
import { BOOT_GLOBAL, type BootFunction, type RealmGlobal } from './seams.js'

const boot: BootFunction = () => {
  throw refuse(BOOT_GLOBAL, 'not-built',
    `${BOOT_GLOBAL} is defined by this version of the package, and what it starts is not built yet: no Electron app boots from it.`)
}

// A plain assignment: the page may replace it, as it may any global the package installs.
;(globalThis as unknown as RealmGlobal)[BOOT_GLOBAL] = boot
