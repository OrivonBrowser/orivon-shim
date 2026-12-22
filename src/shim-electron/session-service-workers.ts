// `session.serviceWorkers`: Electron's view from main of the service workers that are running. The browser keeps a
// page's own, and tells a page no version of one, so none is listed and none is given.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'

const unknown = (): Error => new Error('Could not find service worker with that version_id')

export function createServiceWorkers (): EventEmitter {
  return Object.assign(new EventEmitter(), {
    getAllRunning: (): Record<number, never> => ({}),
    getInfoFromVersionID: (_versionId: number): never => { throw unknown() },
    getFromVersionID: (_versionId: number): never => { throw unknown() },
    getWorkerFromVersionID: (_versionId: number): undefined => undefined,
    startWorkerForScope: async (_scope: string): Promise<never> => { throw refuse('session.serviceWorkers.startWorkerForScope', 'desktop-shell', 'session.serviceWorkers.startWorkerForScope: Failed to start service worker. The browser gives a page no hold on one.') }
  })
}
