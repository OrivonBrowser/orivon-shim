// `run()` of `node:test` (Node's `internal/test_runner/runner`): it starts a child process for every test file and
// reports their events as one run. A page starts no processes and has no files to hand `node` to, so the function is
// there and refuses by name; a test file is run by importing it, and its `test()` calls make the run.

import { refuseShim } from '../errors.js'
import { pinName } from './utils.js'

export function run (..._args: unknown[]): never {
  throw refuseShim('test.run', 'not-applicable',
    'test.run() starts a process per test file and a page has none: import the test files, and every test() they call is part of the run. See docs/compatibility/table-2a-node-modules.md.')
}
pinName(run, 'run')
