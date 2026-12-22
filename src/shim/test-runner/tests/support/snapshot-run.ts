// A snapshot scenario run on the shim: its phases on harnesses of their own over the shim's `fs`, which reads and writes a real
// temporary folder, and what each phase logged, which tests passed and failed, and the files left in the folder, in the form
// record-snapshot.mjs wrote Node's (fixtures/snapshot-<name>.json).

import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { createRealDiskFs } from '../../../tests/support/real-disk-fs.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'
import nodeTest from '../../index.js'
import { ENTRY_FILE, describeThrown, listFiles, prepareFiles, reduceOutcomes, type SnapshotPhase } from './snapshot-scenarios.js'
import { runSuite } from './run-suite.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

/** The folder the phases work in, as the shim's `fs` names it: the root of the app's files, which is also the page's working directory. */
export const DIR = VIRTUAL_ROOT

export interface PhaseResult {
  outcomes: unknown[]
  log: unknown[]
  files: Record<string, string>
}

/** Runs `phases` one after another over one folder. The shim's `fs` is served from a real directory for the time it takes. */
export async function runPhases (phases: SnapshotPhase[]): Promise<PhaseResult[]> {
  const disk = await createRealDiskFs()
  vi.stubGlobal('orivon', { ...disk.orivon, [SYNCHRONOUS]: { fs: disk.syncFs } } as unknown as Orivon)
  const real = disk.root
  const results: PhaseResult[] = []
  const argv = process.argv
  try {
    for (const phase of phases) {
      prepareFiles(real, phase.files)
      const log: unknown[] = []
      // With no entry file the harness reads `process.argv[1]`, which here is the test runner's own.
      if (phase.entry === false) process.argv = ['node']
      const outcome = await runSuite((harness) => {
        phase.declare({
          test: harness.test,
          it: harness.it,
          describe: harness.describe,
          before: harness.before,
          after: harness.after,
          snapshot: (nodeTest as unknown as { snapshot: unknown }).snapshot,
          dir: DIR,
          log: (label, value) => { log.push([label, value === undefined ? null : value]) },
          attempt: (label, fn) => {
            try { fn(); log.push([label, { ok: true }]) } catch (error) { log.push([label, { threw: describeThrown(error, DIR) }]) }
          }
        })
      }, { ...(phase.entry === false ? {} : { entryFile: `${DIR}/${ENTRY_FILE}` }), ...(phase.update === true ? { updateSnapshots: true } : {}), cwd: DIR }).finally(() => { process.argv = argv })
      results.push({ outcomes: reduceOutcomes(outcome.events), log, files: listFiles(real) })
    }
  } finally {
    vi.unstubAllGlobals()
    await disk.cleanup()
  }
  return JSON.parse(JSON.stringify(results).split(DIR).join('<dir>')) as PhaseResult[]
}
