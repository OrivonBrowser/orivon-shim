// Starts the maker of the threads of a page that waits on them, and gives the wait the page's blocking `fs` to answer
// them from (page-wait.ts).

import { offerPageFs, offerThreads } from './page-wait.js'

export function startSpares (): void {
  offerThreads(() => {
    void import('../fs/sync-orivon.js').then(({ trySyncFs, syncFsForFiles, retriedSync }) => {
      offerPageFs({ fs: trySyncFs, forFiles: () => syncFsForFiles('fs.open'), retried: retriedSync })
    })
  })
}
