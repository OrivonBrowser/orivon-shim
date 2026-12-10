// The identity script, `@orivon/shim/electron/identity` (`dist/electron/identity.js`): the first script of a page
// that imports `electron` and has no main, so no boot. A classic script; it sets the Electron identity from the
// versions on its own tag and defines `globalThis.__orivonElectronIdentity` (`identity.ts`). The tag is
// `IdentityScriptAttributes` of `boot-contract.ts`. It is a file of its own so the boot, which imports
// `identity.ts`, defines no such function and reads no tag.

import { installIdentityScript } from './identity.js'
import type { RealmGlobal } from './seams.js'

installIdentityScript(globalThis as unknown as RealmGlobal)
