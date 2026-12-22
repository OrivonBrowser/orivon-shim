// Starts the spare thread of a page that waits on its threads, and gives the wait the page's blocking `fs` to answer
// them from (page-wait.ts).

import { offerPageFs, offerSpares } from './page-wait.js'

export function startSpares (): void {
  offerSpares(() => {
    void import('../fs/sync-orivon.js').then(({ trySyncFs, syncFsForFiles, retriedSync }) => {
      offerPageFs({ fs: trySyncFs, forFiles: () => syncFsForFiles('fs.open'), retried: retriedSync })
    })
  })
}
