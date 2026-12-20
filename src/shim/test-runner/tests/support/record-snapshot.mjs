// Records the snapshot fixtures: runs every phase of every scenario of snapshot-scenarios.ts on Node's own `node:test`
// (24.11.1), in a child process each, over one folder per scenario, and writes what each phase logged, which tests
// passed and failed, and every file in the folder afterwards to `fixtures/snapshot-<name>.json`. Run it as
// `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --disable-warning=ExperimentalWarning src/shim/test-runner/tests/support/record-snapshot.mjs [names]`
// after changing a scenario.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ENTRY_FILE, listFiles, prepareFiles, recordedScenarios } from './snapshot-scenarios.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, '..', 'fixtures')
const runner = join(here, 'run-snapshot-node.mjs')
const reporter = join(here, 'snapshot-reporter.mjs')
mkdirSync(fixtures, { recursive: true })

if (process.version !== 'v24.11.1') console.warn(`recorded with ${process.version}, not v24.11.1`)

function runPhase (name, phases, index, dir, logPath) {
  const phase = phases[index]
  prepareFiles(dir, phase.files)
  const flags = ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--disable-warning=ExperimentalWarning', `--test-reporter=${reporter}`]
  if (phase.update === true) flags.push('--test-update-snapshots')
  const env = { ...process.env, SNAPSHOT_SCENARIO: name, SNAPSHOT_PHASE: String(index), SNAPSHOT_DIR: dir, SNAPSHOT_LOG: logPath }
  let args
  if (phase.entry === false) {
    // `-e` has no entry file: `process.argv[1]` is undefined, as in a page.
    args = [...flags, '--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(runner).href)})`]
  } else {
    writeFileSync(join(dir, ENTRY_FILE), `import ${JSON.stringify(pathToFileURL(runner).href)}\n`)
    args = [...flags, join(dir, ENTRY_FILE)]
  }
  const result = spawnSync(process.execPath, args, { env, encoding: 'utf8', cwd: dir })
  const line = result.stdout.trim().split('\n').find((text) => text.startsWith('['))
  if (line === undefined) throw new Error(`${name} phase ${index}: no outcomes\n${result.stdout}\n${result.stderr}`)
  return { outcomes: JSON.parse(line), log: JSON.parse(readFileSync(logPath, 'utf8')), files: listFiles(dir) }
}

/** One line per item, so a fixture's diff reads by line. */
const lines = (items) => items.length === 0 ? '[]' : `[\n${items.map((item) => `   ${JSON.stringify(item)}`).join(',\n')}\n  ]`
const phaseText = ({ outcomes, log, files }) => [
  '{',
  `  "outcomes": ${lines(outcomes)},`,
  `  "log": ${lines(log)},`,
  `  "files": ${Object.keys(files).length === 0 ? '{}' : `{\n${Object.entries(files).map(([path, text]) => `   ${JSON.stringify(path)}: ${JSON.stringify(text)}`).join(',\n')}\n  }`}`,
  ' }'
].join('\n')

const only = process.argv.slice(2)
for (const [name, phases] of Object.entries(recordedScenarios)) {
  if (only.length > 0 && !only.includes(name)) continue
  const dir = mkdtempSync(join(tmpdir(), 'snapshot-record-'))
  const logPath = join(tmpdir(), `snapshot-record-${process.pid}.log`)
  try {
    const results = phases.map((_, index) => runPhase(name, phases, index, dir, logPath))
    writeFileSync(join(fixtures, `snapshot-${name}.json`), `[\n ${results.map(phaseText).join(',\n ')}\n]\n`.split(dir).join('<dir>'))
    console.error(name, 'recorded')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(logPath, { force: true })
  }
}
