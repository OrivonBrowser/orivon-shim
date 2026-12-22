// The scenario `process.argv[2]` over Node's own `node:test`; record-node.mjs runs it in a child process.
import * as nodeTest from 'node:test'
import { scenarios } from './scenarios.ts'

const name = process.argv[2] as string
const run = scenarios[name]
if (run === undefined) throw new Error(`no scenario ${name}`)
run({ test: nodeTest.test, it: nodeTest.it, describe: nodeTest.describe, suite: nodeTest.suite, before: nodeTest.before, after: nodeTest.after, beforeEach: nodeTest.beforeEach, afterEach: nodeTest.afterEach })
