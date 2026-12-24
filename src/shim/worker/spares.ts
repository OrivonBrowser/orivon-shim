// Starts the maker of the threads of a page that waits on them, and gives the wait the page's blocking `fs` to answer
// them from (page-wait.ts).

import { offerPageFs, offerThreads } from './page-wait.js'
import { namedByDisk } from '../fs/disk-names.js'

export function startSpares (): void {
  offerThreads(() => {
    void import('../fs/sync-orivon.js').then(({ trySyncFs, syncFsForFiles, retriedSync }) => {
      // A thread has turned its paths to the disk's names already (../fs/disk-names.ts).
      offerPageFs({ fs: () => { const fs = trySyncFs(); return fs === undefined ? undefined : namedByDisk(fs) }, forFiles: () => namedByDisk(syncFsForFiles('fs.open')), retried: retriedSync })
    })
  })
}
