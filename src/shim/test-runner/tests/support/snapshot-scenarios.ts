// What a snapshot assertion does, as logs: each scenario is a list of phases, each phase one run of a test file (a run of
// `node` with or without `--test-update-snapshots`, a run of the shim's harness with or without `updateSnapshots`) over a
// folder that keeps the files the earlier phases wrote. The same phase runs on Node's own `node:test`
// (record-snapshot.mjs, Node 24.11.1, writing `fixtures/snapshot-<name>.json`) and on the shim's, and `snapshot.test.ts`
// holds the shim's log, outcomes and files to Node's. Loadable by Node as it is: type annotations only.

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

export interface SnapshotApi {
  test: any
  it: any
  describe: any
  before: any
  after: any
  /** `snapshot` of the module under test: `setDefaultSnapshotSerializers` and `setResolveSnapshotPath`. */
  snapshot: any
  /** The folder the files live in, as the run sees it. */
  dir: string
  /** Keeps a value in the phase's log. */
  log: (label: string, value?: unknown) => void
  /** Runs `fn` and logs what it returned or threw, as `{ ok }` or `{ threw }`. */
  attempt: (label: string, fn: () => unknown) => void
}

export interface SnapshotPhase {
  /** Run with `--test-update-snapshots`. */
  update?: boolean
  /** False runs with no entry file (`process.argv[1]` is undefined), as a page does. Default true. */
  entry?: boolean
  /** Files written into the folder before the phase, by their path from it. */
  files?: Record<string, string>
  declare: (api: SnapshotApi) => void
}

export const ENTRY_FILE = 'suite.mjs'

/** What Node uses when nothing was set: the path beside the entry file, and JSON with two spaces. */
export const defaultResolve = (path: unknown): unknown => typeof path === 'string' ? `${path}.snapshot` : path
export const defaultSerializer = (value: unknown): string => JSON.stringify(value, null, 2)

/** A thrown value without what differs between runs: the folder is `<dir>`, an assertion's message and a syntax error's are left out. */
export function describeThrown (error: any, dir: string): unknown {
  if (error === null || typeof error !== 'object') return { primitive: String(error) }
  const text = (value: unknown): unknown => typeof value === 'string' ? value.split(dir).join('<dir>') : typeof value === 'bigint' ? `${value}n` : value
  const assertion = error.code === 'ERR_ASSERTION'
  const described: Record<string, unknown> = { name: error.name, code: error.code }
  if (!assertion) {
    described.message = error.name === 'SyntaxError' ? undefined : text(error.message)
    described.keys = Object.keys(error)
  }
  for (const key of ['snapshot', 'filename', 'input', 'operator', 'actual', 'expected']) {
    if (key in error) described[key] = text(error[key])
  }
  // What the `fs` raised is the `fs` module's to hold to Node (its own tests do): a system error is named by its code here.
  if (error.cause !== undefined) described.cause = typeof error.cause?.syscall === 'string' ? { name: error.cause.name, code: error.cause.code } : describeThrown(error.cause, dir)
  return described
}

/** Which tests passed and which failed, in the order their results came, with how a failure was caused. */
export function reduceOutcomes (events: Array<{ type: string, data: any }>): unknown[] {
  return events
    .filter((event) => event.type === 'test:pass' || event.type === 'test:fail')
    .map(({ type, data }) => {
      const outcome: Record<string, unknown> = { nesting: data.nesting, name: data.name, ok: type === 'test:pass' }
      const error = data.details?.error
      if (error !== undefined) {
        outcome.failureType = error.failureType
        outcome.causeCode = error.cause?.code
      }
      return outcome
    })
}

/** Every file under `dir` except the entry file, by its path from `dir` written with '/' as Node on Linux wrote the fixtures, with what is in it. */
export function listFiles (dir: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (folder: string): void => {
    // The shim's fs keeps its marks of the app's root in a folder its own `readdir` never shows (../../../fs/root-index.ts).
    for (const entry of readdirSync(folder).sort().filter((name) => name !== '.orivon-shim-root')) {
      const full = join(folder, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (relative(dir, full) !== ENTRY_FILE) files[relative(dir, full).split(sep).join('/')] = readFileSync(full, 'utf8')
    }
  }
  walk(dir)
  return files
}

/** Writes a phase's `files` into `dir`. */
export function prepareFiles (dir: string, files: Record<string, string> | undefined): void {
  for (const [path, content] of Object.entries(files ?? {})) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
}

const unicodeName = 'unicode \u00fcn\u00ef \u2713'

/** The snapshots every kind of value and test name leaves behind. */
function values (api: SnapshotApi): void {
  const { test, describe, it, attempt } = api
  test('basic', (t: any) => {
    attempt('object', () => t.assert.snapshot({ a: 1, b: [1, 2, 'x'] }))
    attempt('escapes', () => t.assert.snapshot('text with `tick` and ${dollar} and \\ backslash\nline2')) // eslint-disable-line no-template-curly-in-string
    attempt('undefined', () => t.assert.snapshot(undefined))
    attempt('null', () => t.assert.snapshot(null))
    attempt('number', () => t.assert.snapshot(12))
    attempt('empty array', () => t.assert.snapshot([]))
    attempt('date', () => t.assert.snapshot(new Date(0)))
  })
  describe('outer', () => {
    it('inner one', (t: any) => { attempt('one', () => t.assert.snapshot({ n: 1 })) })
    it('inner two `quoted` ${x}', (t: any) => { // eslint-disable-line no-template-curly-in-string
      attempt('two', () => t.assert.snapshot({ n: 2 }))
      attempt('three', () => t.assert.snapshot({ n: 3 }))
    })
  })
  test('with serializer', (t: any) => {
    attempt('upper', () => t.assert.snapshot({ z: 1 }, { serializers: [(v: unknown) => JSON.stringify(v), (s: string) => s.toUpperCase()] }))
  })
  test('subtests', async (t: any) => {
    await t.test('child', (c: any) => { attempt('first child', () => c.assert.snapshot('c1')) })
    await t.test('child', (c: any) => { attempt('second child', () => c.assert.snapshot('c2')) })
    attempt('parent after children', () => t.assert.snapshot('p'))
  })
  test('plan', (t: any) => {
    t.plan(2)
    t.assert.snapshot(1)
    t.assert.snapshot(2)
  })
  test('detached', (t: any) => {
    const { snapshot } = t.assert
    attempt('detached', () => snapshot('d'))
  })
  test('same name', (t: any) => { attempt('first', () => t.assert.snapshot('one')) })
  test('same name', (t: any) => { attempt('second', () => t.assert.snapshot('two')) })
  test('quote " and \\ and \n newline', (t: any) => { attempt('quotes', () => t.assert.snapshot('q')) })
  test(unicodeName, (t: any) => { attempt('unicode', () => t.assert.snapshot('u')) })
  test('`tick` ${x}', (t: any) => { attempt('tick', () => t.assert.snapshot('t')) }) // eslint-disable-line no-template-curly-in-string
}

/** One test whose only snapshot is `'value'` (stored under `one 1`). */
const oneValue = (api: SnapshotApi): void => {
  api.test('one', (t: any) => { api.attempt('read', () => t.assert.snapshot('value')) })
}

const canonical = 'exports[`one 1`] = `\n"value"\n`;\n'

export const snapshotScenarios: Record<string, SnapshotPhase[]> = {
  // What a first run writes, and that a second run reads the same file back.
  'write-and-read': [
    { update: true, declare: values },
    { declare: values }
  ],

  // A value that changed fails the test with an assertion error; updating writes the new value.
  'mismatch': [
    {
      update: true,
      declare ({ test }) {
        test('values', (t: any) => { t.assert.snapshot({ n: 1 }); t.assert.snapshot('text') })
        test('fails the test', (t: any) => { t.assert.snapshot({ n: 1 }) })
      }
    },
    {
      declare ({ test, attempt }) {
        test('values', (t: any) => {
          attempt('changed', () => t.assert.snapshot({ n: 2 }))
          attempt('same', () => t.assert.snapshot('text'))
        })
        test('fails the test', (t: any) => { t.assert.snapshot({ n: 3 }) })
      }
    },
    {
      update: true,
      declare ({ test }) {
        test('values', (t: any) => { t.assert.snapshot({ n: 2 }); t.assert.snapshot('text') })
        test('fails the test', (t: any) => { t.assert.snapshot({ n: 3 }) })
      }
    },
    {
      declare ({ test }) {
        test('values', (t: any) => { t.assert.snapshot({ n: 2 }); t.assert.snapshot('text') })
        test('fails the test', (t: any) => { t.assert.snapshot({ n: 3 }) })
      }
    }
  ],

  // A snapshot that is not there: no file, an empty file, a file without the key, a key asked for a second time.
  'missing': [
    { declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: '' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`other 1`] = `\n"value"\n`;\n' }, declare: oneValue },
    {
      files: { [`${ENTRY_FILE}.snapshot`]: canonical },
      declare ({ test, attempt }) {
        test('one', (t: any) => {
          attempt('first', () => t.assert.snapshot('value'))
          attempt('second', () => t.assert.snapshot('value'))
        })
      }
    },
    { declare: oneValue, files: { [`${ENTRY_FILE}.snapshot`]: canonical } }
  ],

  // What a hand-written or old snapshot file may look like and still be read.
  'file-syntax': [
    { files: { [`${ENTRY_FILE}.snapshot`]: canonical }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[\'one 1\'] = \'\\n"value"\\n\';' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports["one 1"] = "\\n\\"value\\"\\n";\n' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: '// header\r\n/* block\r\ncomment */\r\n\r\nexports[`one 1`] = `\r\n"value"\r\n`;\r\n\r\n' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `\\n\\x22value\\u0022\\n`;' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `\\n\\u{22}value\\u{000022}\\n`;' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `a`;\nexports[`one 1`] = `\n"value"\n`;\n' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `\n"value"\n`' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `\n"value"\n`;;\n' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports = 5;' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports = null;' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1` = ;' }, declare: oneValue },
    { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `unterminated;' }, declare: oneValue }
  ],

  // Updating never reads the old file: what the run did not assert is gone, and a damaged file is replaced.
  'update-rewrites': [
    { update: true, files: { [`${ENTRY_FILE}.snapshot`]: `${canonical}\nexports[\`stale 1\`] = \`\nold\n\`;\n` }, declare: oneValue },
    { update: true, files: { [`${ENTRY_FILE}.snapshot`]: 'exports[' }, declare: oneValue },
    { update: true, files: { [`${ENTRY_FILE}.snapshot`]: canonical }, declare ({ test }) { test('unrelated', () => {}) } },
    { update: true, declare ({ test }) { test('no snapshot taken', () => {}) } }
  ],

  // Which file is read, and how the path is chosen: the default beside the entry file, a resolver, no entry file at all.
  'entry-and-resolve': [
    { entry: false, declare: oneValue },
    {
      entry: false,
      update: true,
      declare ({ test, snapshot, dir, attempt, log }) {
        const calls: unknown[] = []
        snapshot.setResolveSnapshotPath((path: unknown) => { calls.push(path === undefined ? 'undefined' : path); return `${dir}/chosen.snap` })
        test('one', (t: any) => {
          attempt('first', () => t.assert.snapshot('value'))
          attempt('second', () => t.assert.snapshot('value'))
          log('resolver arguments', calls)
          log('file path', t.filePath === undefined ? 'undefined' : t.filePath)
          snapshot.setResolveSnapshotPath(defaultResolve)
        })
      }
    },
    {
      declare ({ test, snapshot, dir, attempt, log }) {
        const calls: unknown[] = []
        snapshot.setResolveSnapshotPath((path: unknown) => { calls.push(path); return `${dir}/chosen.snap` })
        test('one', (t: any) => {
          attempt('read', () => t.assert.snapshot('value'))
          log('resolver arguments', calls)
          snapshot.setResolveSnapshotPath(defaultResolve)
        })
      }
    },
    {
      declare ({ test, snapshot, attempt }) {
        snapshot.setResolveSnapshotPath(() => 42)
        test('one', (t: any) => {
          attempt('number', () => t.assert.snapshot('value'))
          snapshot.setResolveSnapshotPath(() => undefined)
          attempt('undefined', () => t.assert.snapshot('value'))
          snapshot.setResolveSnapshotPath(defaultResolve)
        })
      }
    },
    {
      update: true,
      declare ({ test, snapshot, attempt }) {
        snapshot.setResolveSnapshotPath(() => 'nested/relative.snap')
        test('one', (t: any) => {
          attempt('relative', () => t.assert.snapshot('value'))
          snapshot.setResolveSnapshotPath(defaultResolve)
        })
      }
    },
    {
      declare ({ test, snapshot, attempt }) {
        snapshot.setResolveSnapshotPath(() => 'nested/relative.snap')
        test('one', (t: any) => {
          attempt('relative', () => t.assert.snapshot('value'))
          snapshot.setResolveSnapshotPath(defaultResolve)
        })
      }
    },
    {
      declare ({ test, snapshot, attempt }) {
        test('arguments', () => {
          attempt('resolver is a string', () => snapshot.setResolveSnapshotPath('x'))
          attempt('resolver is missing', () => snapshot.setResolveSnapshotPath())
        })
      }
    }
  ],

  // The functions a value goes through, set for every call or for one.
  'serializers': [
    {
      update: true,
      declare ({ test, snapshot, attempt, log }) {
        test('default', (t: any) => {
          attempt('object', () => t.assert.snapshot({ a: 1 }))
          attempt('string', () => t.assert.snapshot('s'))
        })
        test('replaced default', (t: any) => {
          snapshot.setDefaultSnapshotSerializers([(v: unknown) => `<${String(v)}>`])
          attempt('text', () => t.assert.snapshot('x'))
          attempt('none', () => t.assert.snapshot('y', { serializers: [] }))
          attempt('none on an object', () => t.assert.snapshot({ o: 1 }, { serializers: [] }))
          attempt('number result', () => t.assert.snapshot(1, { serializers: [() => 42] }))
          snapshot.setDefaultSnapshotSerializers([defaultSerializer])
        })
        test('throwing serializer', (t: any) => {
          attempt('throws', () => t.assert.snapshot(1, { serializers: [() => { throw new Error('nope') }] }))
          attempt('bigint', () => t.assert.snapshot(1n))
          log('afterwards', 'ok')
        })
        test('argument errors', (t: any) => {
          attempt('default is a string', () => snapshot.setDefaultSnapshotSerializers('x'))
          attempt('default holds a number', () => snapshot.setDefaultSnapshotSerializers([() => 'a', 1]))
          attempt('default missing', () => snapshot.setDefaultSnapshotSerializers())
          attempt('options is a number', () => t.assert.snapshot(1, 5))
          attempt('options is null', () => t.assert.snapshot(1, null))
          attempt('options is an array', () => t.assert.snapshot(1, []))
          attempt('serializers is a string', () => t.assert.snapshot(1, { serializers: 'x' }))
          attempt('serializers holds a string', () => t.assert.snapshot(1, { serializers: [() => 'a', 'b'] }))
        })
      }
    },
    {
      declare ({ test, snapshot, attempt }) {
        test('default', (t: any) => {
          attempt('object', () => t.assert.snapshot({ a: 1 }))
          attempt('string', () => t.assert.snapshot('s'))
        })
        test('replaced default', (t: any) => {
          snapshot.setDefaultSnapshotSerializers([(v: unknown) => `<${String(v)}>`])
          attempt('text', () => t.assert.snapshot('x'))
          attempt('none', () => t.assert.snapshot('y', { serializers: [] }))
          attempt('none on an object', () => t.assert.snapshot({ o: 1 }, { serializers: [] }))
          attempt('number result', () => t.assert.snapshot(1, { serializers: [() => 42] }))
          snapshot.setDefaultSnapshotSerializers([defaultSerializer])
        })
      }
    }
  ],

  // `fileSnapshot`: a value kept whole in a file of its own, not in the entry file's snapshot file.
  'file-snapshot': [
    {
      update: true,
      declare ({ test, dir, attempt }) {
        test('files', (t: any) => {
          attempt('json', () => t.assert.fileSnapshot({ f: 1 }, `${dir}/out/sub/f.json`))
          attempt('text', () => t.assert.fileSnapshot('plain text', `${dir}/out/plain.txt`, { serializers: [(v: string) => `${v}\n`] }))
          attempt('overwrites', () => t.assert.fileSnapshot('again', `${dir}/out/plain.txt`, { serializers: [] }))
        })
      }
    },
    {
      declare ({ test, dir, attempt }) {
        test('files', (t: any) => {
          attempt('json', () => t.assert.fileSnapshot({ f: 1 }, `${dir}/out/sub/f.json`))
          attempt('text', () => t.assert.fileSnapshot('again', `${dir}/out/plain.txt`, { serializers: [] }))
          attempt('changed', () => t.assert.fileSnapshot({ f: 2 }, `${dir}/out/sub/f.json`))
          attempt('missing', () => t.assert.fileSnapshot({ f: 1 }, `${dir}/out/none.json`))
          attempt('a folder', () => t.assert.fileSnapshot({ f: 1 }, `${dir}/out/sub`))
        })
        test('fails the test', (t: any) => { t.assert.fileSnapshot('x', `${dir}/out/none.json`) })
      }
    },
    {
      declare ({ test, dir, attempt }) {
        test('arguments', (t: any) => {
          attempt('path is a number', () => t.assert.fileSnapshot({}, 1))
          attempt('path is missing', () => t.assert.fileSnapshot({}))
          attempt('options is a number', () => t.assert.fileSnapshot({}, `${dir}/out/plain.txt`, 5))
          attempt('serializers is a string', () => t.assert.fileSnapshot({}, `${dir}/out/plain.txt`, { serializers: 'x' }))
        })
      }
    },
    {
      update: true,
      files: { 'blocker': 'a file where a folder is wanted' },
      declare ({ test, dir, attempt }) {
        test('write errors', (t: any) => {
          attempt('under a file', () => t.assert.fileSnapshot('x', `${dir}/blocker/inner.txt`))
        })
      }
    }
  ],

  // What stands in the snapshot file for nested names and for tests that share a name: the second `same name` counts on.
  'names': [
    {
      update: true,
      declare ({ test, describe, it, attempt }) {
        describe('suite', () => {
          describe('nested', () => {
            it('deep', (t: any) => { attempt('deep', () => t.assert.snapshot(1)) })
          })
          it('with children', async (t: any) => {
            await t.test('first', async (c: any) => {
              await c.test('grandchild', (g: any) => { attempt('grandchild', () => g.assert.snapshot(2)) })
            })
          })
        })
        test('same', (t: any) => { attempt('one', () => t.assert.snapshot(1)); attempt('two', () => t.assert.snapshot(2)) })
        test('same', (t: any) => { attempt('three', () => t.assert.snapshot(3)) })
        test('', (t: any) => { attempt('empty name', () => t.assert.snapshot('empty')) })
      }
    },
    {
      declare ({ test, describe, it, attempt }) {
        describe('suite', () => {
          describe('nested', () => {
            it('deep', (t: any) => { attempt('deep', () => t.assert.snapshot(1)) })
          })
          it('with children', async (t: any) => {
            await t.test('first', async (c: any) => {
              await c.test('grandchild', (g: any) => { attempt('grandchild', () => g.assert.snapshot(2)) })
            })
          })
        })
        test('same', (t: any) => { attempt('one', () => t.assert.snapshot(1)); attempt('two', () => t.assert.snapshot(2)) })
        test('same', (t: any) => { attempt('three', () => t.assert.snapshot(3)) })
        test('', (t: any) => { attempt('empty name', () => t.assert.snapshot('empty')) })
      }
    }
  ]
}

/**
 * A file the shim reads differently on purpose: Node runs a snapshot file as a script, the shim reads it as data and
 * refuses what is not an assignment of text to `exports[<text>]`. Recorded the same way, held to a statement of its own.
 */
export const scriptSnapshotFile: SnapshotPhase[] = [
  { files: { [`${ENTRY_FILE}.snapshot`]: 'const v = \'\\n"value"\\n\';\nexports[`one 1`] = v;\n' }, declare: oneValue },
  { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one ${1}`] = `\n"value"\n`;\n' }, declare: oneValue },
  { files: { [`${ENTRY_FILE}.snapshot`]: 'exports[`one 1`] = `\n"va` + `lue"\n`;\n' }, declare: oneValue }
]

/** Every scenario Node is asked to record: the ones held equal, and the file read differently on purpose. */
export const recordedScenarios: Record<string, SnapshotPhase[]> = { ...snapshotScenarios, 'script-snapshot-file': scriptSnapshotFile }
