// Every case of windows-held.test.ts once more, on a site that has a hard link and a symbolic link somewhere else.

import { linkedSite } from './support/linked-site.js'

linkedSite.on = true
await import('./windows-held.test.js')
