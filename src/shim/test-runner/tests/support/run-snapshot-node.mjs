// One phase of a snapshot scenario over Node's own `node:test`; record-snapshot.mjs starts it in a child process with the
// scenario, the phase, the folder and the log's path in the environment (not in `argv`: `process.argv[1]` is the entry file).
import { writeFileSync } from 'node:fs'
import * as nodeTest from 'node:test'
import { describeThrown, recordedScenarios } from './snapshot-scenarios.ts'

const { SNAPSHOT_SCENARIO: name, SNAPSHOT_PHASE: index, SNAPSHOT_DIR: dir, SNAPSHOT_LOG: logPath } = process.env
const phase = recordedScenarios[name][Number(index)]
const logs = []
process.on('exit', () => { writeFileSync(logPath, JSON.stringify(logs)) })

phase.declare({
  test: nodeTest.test,
  it: nodeTest.it,
  describe: nodeTest.describe,
  before: nodeTest.before,
  after: nodeTest.after,
  snapshot: nodeTest.snapshot,
  dir,
  log: (label, value) => { logs.push([label, value === undefined ? null : value]) },
  attempt: (label, fn) => {
    try { fn(); logs.push([label, { ok: true }]) } catch (error) { logs.push([label, { threw: describeThrown(error, dir) }]) }
  }
})
