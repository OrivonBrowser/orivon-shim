// A site that serves the WASIX fixture, with `spawn` running it as a page does: the real ChildProcess, the real Worker
// runtime (in this process) and the real kernel, its guest threads on Node workers.

import esbuild from 'esbuild'
import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../../globals.js'
import { useLinkFs } from '../../../fs/link-store.js'
import { refresh } from '../../../fs/links.js'
import { setOrivon } from '../../../orivon-global.js'
import { createRealDiskFs, type RealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { fixture } from '../../../wasix/tests/support/fixture.js'
import { buildGuest } from '../../../wasix/tests/support/guest-bundle.mjs'
import { enableEngineFeatures, guestFile, NodeGuestWorker } from '../../../wasix/tests/support/run-program.js'

export const ORIGIN = 'https://app.test'
export const PROGRAM = '/bin/spawn.wasm'

const guests: NodeGuestWorker[] = []
let guest = ''

/** What `vi.mock` puts in the place of wasix/kernel/launch.js, whose Worker Node has not. */
export function createGuestWorker (): NodeGuestWorker {
  const made = new NodeGuestWorker(guestFile(guest))
  guests.push(made)
  return made
}

/** The guest Workers that have not ended. */
export const guestsAlive = (): number => guests.filter((each) => each.alive).length

export interface Site {
  readonly disk: RealDiskFs
  readonly process: ShimProcess
  /** What the site serves, by path: the fixture at `PROGRAM`, and what a test adds. */
  readonly served: Map<string, Uint8Array>
  close (): Promise<void>
}

export async function openSite (): Promise<Site> {
  enableEngineFeatures()
  if (guest === '') guest = await buildGuest(esbuild)
  const disk = await createRealDiskFs()
  const served = new Map<string, Uint8Array>([[PROGRAM, fixture('linux-spawn', 'asyncify')]])
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('self', { location: { origin: ORIGIN } })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => {
    const bytes = served.get(new URL(url).pathname)
    return bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes as Uint8Array<ArrayBuffer>)
  })
  useLinkFs(disk.orivon.fs)
  // A Worker is a realm of its own and reads the store's listing afresh; in this one process that is asked for.
  await refresh()
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return {
    disk,
    process: target.process as ShimProcess,
    served,
    close: async () => {
      // A killed child's Worker is only flagged here; a browser ends its guest threads with it.
      for (const each of guests.splice(0)) each.terminate()
      vi.unstubAllGlobals()
      // A child host a test made keeps its own `orivon`, whose folder goes with this site.
      setOrivon(undefined as unknown as Orivon)
      await disk.cleanup()
    }
  }
}
