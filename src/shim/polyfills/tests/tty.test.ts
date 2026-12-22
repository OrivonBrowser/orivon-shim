// `tty`, held equal to Node 24's: every case is a function body of `(tty, log)` run against the shim's module and, in one
// Node process beside it, against Node's own, and the two answers (what was logged, what was thrown) must be equal. The
// Node child has pipes for its descriptors, so it too has no terminal, which is the page's position: every constructor
// throws in both. Nothing here reads a terminal. (Node takes a pipe or a socket for a descriptor a stream can be made over,
// so the child's own descriptors are files and /dev/null: libuv refuses those, as it refuses every descriptor a page has.)

import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Duplex } from '../stream.js'
import tty, * as ttyNamespace from '../tty.js'
import { format } from '../util.js'
import { getSystemErrorMessage, getSystemErrorName } from '../util-system-errors.js'
import { asLinuxHost } from '../../tests/support/linux-host.js'

interface Outcome {
  readonly log: string[]
  readonly thrown: Record<string, unknown> | null
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 10)) }

const NODE_RUNNER = fileURLToPath(new URL('./tty-cases-node.cjs', import.meta.url))

/** Every body, in order, in a Node of its own: what each logged and threw. The bodies go in a file: a command line has a limit on Windows. */
function inNode (bodies: Record<string, string>): Record<string, Outcome> {
  const dir = mkdtempSync(join(tmpdir(), 'tty-case-'))
  const errors = openSync(join(dir, 'stderr.txt'), 'w')
  try {
    writeFileSync(join(dir, 'bodies.json'), JSON.stringify(bodies))
    const run = spawnSync(process.execPath, [NODE_RUNNER, join(dir, 'bodies.json')], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'ignore', errors, 'pipe'] })
    const reply = (run.output?.[3] ?? '') as string
    if (reply === '') throw new Error(`node failed: ${String(run.error)} ${run.status} ${readFileSync(join(dir, 'stderr.txt'), 'utf8')}`)
    return JSON.parse(reply) as Record<string, Outcome>
  } finally {
    closeSync(errors)
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * What Node answered, as Node on Linux would. libuv numbers and words an errno by the system: on Windows it has no name for
 * errno -9 or -25 (`Unknown system error -9`, where Linux has EBADF and ENOTTY), and it refuses a descriptor that is no
 * terminal with EBADF where Linux says EINVAL. Node on Windows cannot be made to answer as Linux, so there the words are the
 * shim's own table, which util-system-errors.test.ts holds to Node on Linux. On any other host nothing changes.
 */
function asLinuxOutcome (outcome: Outcome | undefined): Outcome | undefined {
  if (process.platform !== 'win32' || outcome === undefined) return outcome
  const named = (value: unknown): unknown => typeof value === 'string' ? value.replace(/Unknown system error (-\d+)/g, (whole: string, errno: string) => getSystemErrorName(Number(errno))) : value
  let { thrown } = outcome
  const info = thrown?.['info'] as { code: string, errno: number, message: string } | null | undefined
  if (thrown?.['code'] === 'ERR_TTY_INIT_FAILED' && info !== null && info !== undefined) {
    const linux = { code: 'EINVAL', errno: -22, message: getSystemErrorMessage(-22) }
    const swap = (value: unknown): unknown => typeof value === 'string' ? value.replace(`${info.code} (${info.message})`, `${linux.code} (${linux.message})`) : value
    thrown = { ...thrown, errno: linux.errno, info: { ...info, ...linux }, header: swap(thrown['header']), message: swap(thrown['message']), text: swap(thrown['text']) }
  }
  return { log: outcome.log.map((line) => named(line) as string), thrown }
}

const show = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)

function describeError (e: Error & Record<string, unknown>): Record<string, unknown> {
  return {
    name: e.name, code: e.code, message: e.message, header: String(e.stack).split('\n')[0], text: String(e), keys: Object.keys(e),
    info: e['info'] === undefined ? null : e['info'], errno: e['errno'], syscall: e['syscall'], isError: e instanceof Error, isRange: e instanceof RangeError, isType: e instanceof TypeError
  }
}

async function inPage (bodies: Record<string, string>): Promise<Record<string, Outcome>> {
  const out: Record<string, Outcome> = {}
  for (const [name, body] of Object.entries(bodies)) {
    const log: string[] = []
    let thrown: Record<string, unknown> | null = null
    try {
      // The page's process says linux; the test's own process is the host's, so a case reads it as Linux's (support/linux-host.ts).
      asLinuxHost(() => new Function('tty', 'log', body)(tty, (...args: unknown[]) => { log.push(args.map(show).join(' ')) }))
    } catch (error) {
      thrown = describeError(error as Error & Record<string, unknown>)
    }
    await settle()
    out[name] = { log, thrown }
  }
  return out
}

/** Runs every case on both sides and compares them one by one. */
function besideNode (cases: Record<string, string>): void {
  let node: Record<string, Outcome>
  let page: Record<string, Outcome>
  // One Node child runs every case: on a slow runner it takes seconds to start, and the spawn bounds it at 30 s.
  it('runs the cases', async () => {
    node = inNode(cases)
    page = await inPage(cases)
  }, 30_000)
  for (const name of Object.keys(cases)) {
    it(name, () => { expect(page[name]).toEqual(asLinuxOutcome(node[name])) })
  }
}

const WS = 'tty.WriteStream.prototype'
const RS = 'tty.ReadStream.prototype'
/** A stream-like object that logs what is written to it. */
const FAKE = "const fake = { columns: 80, rows: 24, write (data, callback) { log('write', data.replace(/\\x1b/g, 'ESC'), typeof callback); if (typeof callback === 'function') callback(null); return true }, emit (...args) { log('emit', args.map((a) => a instanceof Error ? a.message + ' ' + a.code + ' ' + a.errno + ' ' + a.syscall : a)) } }; "

describe('tty constructors, beside Node 24', () => {
  const fds: Record<string, string> = {
    '0': '0', '1': '1', '2': '2', '99': '99', '2147483647': '2147483647', '2**31': '2 ** 31', '-1': '-1', '1.5': '1.5', 'NaN': 'NaN', 'Infinity': 'Infinity',
    'the string x': "'x'", 'the string 1': "'1'", 'the empty string': "''", 'null': 'null', 'undefined': 'undefined', 'true': 'true',
    'a function': '(function f () {})', 'a bigint': '0n', 'a symbol': "Symbol('s')", 'negative zero': '-0'
  }
  const cases: Record<string, string> = {}
  for (const [label, expression] of Object.entries(fds)) {
    cases[`new ReadStream(${label})`] = `new tty.ReadStream(${expression})`
    cases[`new WriteStream(${label})`] = `new tty.WriteStream(${expression})`
  }
  cases['ReadStream() with no argument'] = 'new tty.ReadStream()'
  cases['WriteStream() with no argument'] = 'new tty.WriteStream()'
  cases['ReadStream(0, options)'] = 'new tty.ReadStream(0, { highWaterMark: 1 })'
  cases['ReadStream(0) without new'] = 'tty.ReadStream(0)'
  cases['WriteStream(1) without new'] = 'tty.WriteStream(1)'
  cases['ReadStream(-1) without new'] = 'tty.ReadStream(-1)'
  cases['WriteStream(-1) without new'] = 'tty.WriteStream(-1)'
  cases['called through a subclass'] = 'class Mine extends tty.WriteStream { }; new Mine(1)'
  cases['called through Reflect.construct'] = 'Reflect.construct(tty.ReadStream, [0])'
  besideNode(cases)

  it('names the descriptor in the message of a refusal for a value that is no integer', () => {
    expect(() => new tty.WriteStream('x' as unknown as number)).toThrow('"fd" must be a positive integer: x')
  })

  // Node's `%s` shows an object as util.inspect does, so the page names one through its own `util.format`.
  it('names an object the way the page\'s util.format shows it for %s', () => {
    for (const value of [{}, [1, 2], { a: 1 }]) {
      expect(() => new tty.ReadStream(value as unknown as number)).toThrow(`"fd" must be a positive integer: ${format('%s', value)}`)
    }
  })
})

describe('the shape of tty.ReadStream, tty.WriteStream and tty.isatty, beside Node 24', () => {
  besideNode({
    'the names the module has': 'log(Object.getOwnPropertyNames(tty).sort())',
    'ReadStream: own names, length and name': 'log(Object.getOwnPropertyNames(tty.ReadStream).sort(), tty.ReadStream.length, tty.ReadStream.name, typeof tty.ReadStream)',
    'WriteStream: own names, length and name': 'log(Object.getOwnPropertyNames(tty.WriteStream).sort(), tty.WriteStream.length, tty.WriteStream.name, typeof tty.WriteStream)',
    'ReadStream.prototype: own names': `log(Object.getOwnPropertyNames(${RS}).sort())`,
    'WriteStream.prototype: own names': `log(Object.getOwnPropertyNames(${WS}).sort())`,
    'the prototype members: kind, length and name': `for (const [label, proto] of [['RS', ${RS}], ['WS', ${WS}]]) for (const n of Object.getOwnPropertyNames(proto).sort()) { const d = Object.getOwnPropertyDescriptor(proto, n); log(label, n, typeof d.value, typeof d.value === 'function' ? d.value.length : d.value, typeof d.value === 'function' ? d.value.name : '', d.enumerable, d.writable) }`,
    'the constructor of each prototype': `log(${RS}.constructor === tty.ReadStream, ${WS}.constructor === tty.WriteStream)`,
    'isTTY, isRaw and the window on the prototypes': `log(${WS}.isTTY, ${RS}.isTTY, ${RS}.isRaw, ${WS}.columns, ${WS}.rows)`,
    'isatty: function, length and name': 'log(typeof tty.isatty, tty.isatty.length, tty.isatty.name)',
    'isatty with a descriptor, a number that is none, and a value that is no number': "log(tty.isatty(0), tty.isatty(1), tty.isatty(2), tty.isatty(99), tty.isatty(-1), tty.isatty(1.5), tty.isatty('1'), tty.isatty(), tty.isatty(null), tty.isatty(2 ** 31))"
  })

  it('has the classes of the stream module in its chain, in the place of Node\'s net.Socket, which would bring the whole net module into a bundle that wants only tty', () => {
    expect(tty.ReadStream.prototype).toBeInstanceOf(Duplex)
    expect(tty.WriteStream.prototype).toBeInstanceOf(Duplex)
    expect(Object.getPrototypeOf(tty.ReadStream)).toBe(Duplex)
    expect(Object.getPrototypeOf(tty.WriteStream)).toBe(Duplex)
  })

  it('exports the classes by name from the namespace too, which a bundled require() reads', () => {
    expect(ttyNamespace.ReadStream).toBe(tty.ReadStream)
    expect(ttyNamespace.WriteStream).toBe(tty.WriteStream)
    expect(ttyNamespace.isatty).toBe(tty.isatty)
  })
})

describe('the cursor and screen writers of tty.WriteStream.prototype, beside Node 24', () => {
  besideNode({
    'cursorTo(x)': `${FAKE}${WS}.cursorTo.call(fake, 4)`,
    'cursorTo(x, y)': `${FAKE}${WS}.cursorTo.call(fake, 4, 7)`,
    'cursorTo(0, 0)': `${FAKE}${WS}.cursorTo.call(fake, 0, 0)`,
    'cursorTo(x, callback)': `${FAKE}log(${WS}.cursorTo.call(fake, 4, () => {}))`,
    'cursorTo(x, undefined, callback)': `${FAKE}log(${WS}.cursorTo.call(fake, 4, undefined, () => {}))`,
    'cursorTo(x, y, callback)': `${FAKE}log(${WS}.cursorTo.call(fake, 4, 7, () => {}))`,
    'cursorTo with a negative x': `${FAKE}${WS}.cursorTo.call(fake, -3)`,
    'cursorTo with a fraction': `${FAKE}${WS}.cursorTo.call(fake, 1.5, 2.5)`,
    'cursorTo(NaN)': `${FAKE}${WS}.cursorTo.call(fake, NaN)`,
    'cursorTo(1, NaN)': `${FAKE}${WS}.cursorTo.call(fake, 1, NaN)`,
    'cursorTo(non-number x, number y)': `${FAKE}${WS}.cursorTo.call(fake, 'a', 1)`,
    'cursorTo(undefined, number y)': `${FAKE}${WS}.cursorTo.call(fake, undefined, 1)`,
    'cursorTo with neither a number': `${FAKE}log(${WS}.cursorTo.call(fake, 'a', 'b'))`,
    'cursorTo with nothing': `${FAKE}log(${WS}.cursorTo.call(fake))`,
    'cursorTo with nothing and a callback': `${FAKE}log(${WS}.cursorTo.call(fake, undefined, undefined, () => log('called')))`,
    'cursorTo with a callback that is no function': `${FAKE}${WS}.cursorTo.call(fake, 1, 2, 'cb')`,
    'cursorTo on null': `log(${WS}.cursorTo.call(null, 1, 2, () => log('called')))`,
    'cursorTo on undefined': `log(${WS}.cursorTo.call(undefined, 1))`,
    'moveCursor(0, 0)': `${FAKE}log(${WS}.moveCursor.call(fake, 0, 0))`,
    'moveCursor right': `${FAKE}${WS}.moveCursor.call(fake, 3, 0)`,
    'moveCursor left': `${FAKE}${WS}.moveCursor.call(fake, -3, 0)`,
    'moveCursor down': `${FAKE}${WS}.moveCursor.call(fake, 0, 2)`,
    'moveCursor up': `${FAKE}${WS}.moveCursor.call(fake, 0, -2)`,
    'moveCursor both': `${FAKE}${WS}.moveCursor.call(fake, 3, -2)`,
    'moveCursor left and down': `${FAKE}${WS}.moveCursor.call(fake, -1, 1)`,
    'moveCursor with strings': `${FAKE}${WS}.moveCursor.call(fake, '2', '-3')`,
    'moveCursor with a non-number dx': `${FAKE}${WS}.moveCursor.call(fake, 'a', 1)`,
    'moveCursor with a callback': `${FAKE}${WS}.moveCursor.call(fake, 1, 1, () => {})`,
    'moveCursor with nothing to move and a callback': `${FAKE}${WS}.moveCursor.call(fake, 0, 0, () => log('called'))`,
    'moveCursor with a callback that is no function': `${FAKE}${WS}.moveCursor.call(fake, 1, 1, 5)`,
    'moveCursor on null': `log(${WS}.moveCursor.call(null, 1, 1, () => log('called')))`,
    'clearLine to the left': `${FAKE}${WS}.clearLine.call(fake, -1)`,
    'clearLine to the right': `${FAKE}${WS}.clearLine.call(fake, 1)`,
    'clearLine whole': `${FAKE}${WS}.clearLine.call(fake, 0)`,
    'clearLine with no direction': `${FAKE}${WS}.clearLine.call(fake)`,
    'clearLine with a string direction': `${FAKE}${WS}.clearLine.call(fake, 'x')`,
    'clearLine with a callback': `${FAKE}${WS}.clearLine.call(fake, 1, () => {})`,
    'clearLine with a callback that is no function': `${FAKE}${WS}.clearLine.call(fake, 1, {})`,
    'clearLine on null': `log(${WS}.clearLine.call(null, 1, () => log('called')))`,
    'clearScreenDown': `${FAKE}${WS}.clearScreenDown.call(fake)`,
    'clearScreenDown with a callback': `${FAKE}${WS}.clearScreenDown.call(fake, () => {})`,
    'clearScreenDown with a callback that is no function': `${FAKE}${WS}.clearScreenDown.call(fake, 1)`,
    'clearScreenDown on undefined': `log(${WS}.clearScreenDown.call(undefined, () => log('called')))`,
    'what a writer returns is what write returned': `const fake = { write () { return false } }; log(${WS}.cursorTo.call(fake, 1), ${WS}.moveCursor.call(fake, 1, 1), ${WS}.clearLine.call(fake, 0), ${WS}.clearScreenDown.call(fake))`
  })
})

describe('tty.WriteStream.prototype.getWindowSize, _refreshSize and tty.ReadStream.prototype.setRawMode, beside Node 24', () => {
  besideNode({
    'getWindowSize reads the size the object holds': `log(${WS}.getWindowSize.call({ columns: 80, rows: 24 }))`,
    'getWindowSize of an object with none': `log(${WS}.getWindowSize.call({}))`,
    '_refreshSize takes a new size and says so': `${FAKE}fake._handle = { getWindowSize (size) { size[0] = 100; size[1] = 30; return 0 } }; fake.emit = (event) => log('emit', event); ${WS}._refreshSize.call(fake); log(fake.columns, fake.rows)`,
    '_refreshSize with the same size says nothing': `${FAKE}fake._handle = { getWindowSize (size) { size[0] = 80; size[1] = 24; return 0 } }; fake.emit = (event) => log('emit', event); ${WS}._refreshSize.call(fake); log(fake.columns, fake.rows)`,
    '_refreshSize with no size yet': "const fake = { _handle: { getWindowSize (size) { size[0] = 5; size[1] = 6; return 0 } }, emit: (event) => log('emit', event) }; " + `${WS}._refreshSize.call(fake); log(fake.columns, fake.rows)`,
    '_refreshSize with an error': `${FAKE}fake._handle = { getWindowSize () { return -9 } }; ${WS}._refreshSize.call(fake); log(fake.columns, fake.rows)`,
    '_refreshSize with an error that is not known': `${FAKE}fake._handle = { getWindowSize () { return -4095 } }; ${WS}._refreshSize.call(fake)`,
    '_refreshSize with no handle': `${FAKE}${WS}._refreshSize.call(fake)`,
    'setRawMode(true)': `const fake = { isRaw: false, _handle: { setRawMode (flag) { log('handle', flag); return 0 } } }; log(${RS}.setRawMode.call(fake, true) === fake, fake.isRaw)`,
    'setRawMode(false) after true': `const fake = { isRaw: true, _handle: { setRawMode (flag) { log('handle', flag); return 0 } } }; log(${RS}.setRawMode.call(fake, false) === fake, fake.isRaw)`,
    'setRawMode with a value that is no boolean': `const fake = { isRaw: false, _handle: { setRawMode (flag) { log('handle', flag); return 0 } } }; ${RS}.setRawMode.call(fake, 'yes'); log(fake.isRaw); ${RS}.setRawMode.call(fake, 0); log(fake.isRaw); ${RS}.setRawMode.call(fake); log(fake.isRaw)`,
    'setRawMode with no handle': `const fake = { isRaw: false }; log(${RS}.setRawMode.call(fake, true) === fake, fake.isRaw)`,
    'setRawMode with an error': `${FAKE}fake.isRaw = false; fake._handle = { setRawMode () { return -25 } }; log(${RS}.setRawMode.call(fake, true) === fake, fake.isRaw)`,
    'setRawMode with an error that is not known': `${FAKE}fake.isRaw = false; fake._handle = { setRawMode () { return -4095 } }; ${RS}.setRawMode.call(fake, true)`
  })
})

describe('tty.WriteStream.prototype.getColorDepth and hasColors, beside Node 24', () => {
  const ENVS: Record<string, string> = {
    'an empty environment': '{}',
    'FORCE_COLOR empty': "{ FORCE_COLOR: '' }",
    'FORCE_COLOR 1': "{ FORCE_COLOR: '1' }",
    'FORCE_COLOR true': "{ FORCE_COLOR: 'true' }",
    'FORCE_COLOR 2': "{ FORCE_COLOR: '2' }",
    'FORCE_COLOR 3': "{ FORCE_COLOR: '3' }",
    'FORCE_COLOR 0': "{ FORCE_COLOR: '0' }",
    'FORCE_COLOR false': "{ FORCE_COLOR: 'false' }",
    'FORCE_COLOR 4': "{ FORCE_COLOR: '4' }",
    'FORCE_COLOR beats NO_COLOR': "{ FORCE_COLOR: '2', NO_COLOR: '1' }",
    'NO_COLOR': "{ NO_COLOR: '1', COLORTERM: 'truecolor' }",
    'NO_COLOR empty': "{ NO_COLOR: '', COLORTERM: 'truecolor' }",
    'NODE_DISABLE_COLORS': "{ NODE_DISABLE_COLORS: '1', COLORTERM: 'truecolor' }",
    'NODE_DISABLE_COLORS empty': "{ NODE_DISABLE_COLORS: '', TERM: 'xterm' }",
    'TERM dumb': "{ TERM: 'dumb', COLORTERM: 'truecolor' }",
    'TMUX': "{ TMUX: '/tmp/tmux', TERM: 'dumb' }",
    'TMUX empty': "{ TMUX: '' }",
    'Azure DevOps': "{ TF_BUILD: 'True', AGENT_NAME: 'a' }",
    'half of Azure DevOps': "{ TF_BUILD: 'True' }",
    'CI alone': "{ CI: '1' }",
    'CI with GitHub Actions': "{ CI: '1', GITHUB_ACTIONS: '1' }",
    'CI with CircleCI': "{ CI: '1', CIRCLECI: '1' }",
    'CI with GitLab': "{ CI: '1', GITLAB_CI: '1' }",
    'CI with Travis': "{ CI: '1', TRAVIS: '1' }",
    'CI with Appveyor': "{ CI: '1', APPVEYOR: '1' }",
    'CI with Buildkite': "{ CI: '1', BUILDKITE: '1' }",
    'CI with Drone': "{ CI: '1', DRONE: '1' }",
    'CI with Gitea': "{ CI: '1', GITEA_ACTIONS: '1' }",
    'CI codeship': "{ CI: '1', CI_NAME: 'codeship' }",
    'CI and a terminal': "{ CI: '1', TERM: 'xterm-256color' }",
    'a CI variable without CI': "{ GITHUB_ACTIONS: '1' }",
    'TeamCity 9.1': "{ TEAMCITY_VERSION: '9.1.0' }",
    'TeamCity 9.0': "{ TEAMCITY_VERSION: '9.0.5' }",
    'TeamCity 2020': "{ TEAMCITY_VERSION: '2020.1' }",
    'TeamCity 8': "{ TEAMCITY_VERSION: '8.1.2' }",
    'TeamCity 10.0': "{ TEAMCITY_VERSION: '10.0.1' }",
    'iTerm 2': "{ TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '2.9' }",
    'iTerm 3': "{ TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.4.1' }",
    'iTerm with no version': "{ TERM_PROGRAM: 'iTerm.app' }",
    'HyperTerm': "{ TERM_PROGRAM: 'HyperTerm' }",
    'MacTerm': "{ TERM_PROGRAM: 'MacTerm' }",
    'Apple Terminal': "{ TERM_PROGRAM: 'Apple_Terminal' }",
    'another program': "{ TERM_PROGRAM: 'vscode' }",
    'COLORTERM truecolor': "{ COLORTERM: 'truecolor' }",
    'COLORTERM 24bit': "{ COLORTERM: '24bit' }",
    'COLORTERM other': "{ COLORTERM: '1' }",
    'TERM truecolor': "{ TERM: 'iterm2-truecolor' }",
    'TERM xterm-256color': "{ TERM: 'xterm-256color' }",
    'TERM xterm': "{ TERM: 'xterm' }",
    'TERM screen': "{ TERM: 'screen' }",
    'TERM vt100': "{ TERM: 'vt100' }",
    'TERM linux': "{ TERM: 'linux' }",
    'TERM ansi': "{ TERM: 'ansi' }",
    'TERM with color in it': "{ TERM: 'mycolor' }",
    'TERM direct': "{ TERM: 'xterm-direct' }",
    'TERM con80x25': "{ TERM: 'con80x25' }",
    'TERM rxvt': "{ TERM: 'rxvt-unicode' }",
    'TERM rxvt 24 bit': "{ TERM: 'rxvt-unicode-24bit' }",
    'TERM in capitals': "{ TERM: 'XTERM' }",
    'TERM kitty': "{ TERM: 'xterm-kitty' }",
    'TERM mosh': "{ TERM: 'mosh' }",
    'TERM putty': "{ TERM: 'putty' }",
    'TERM eterm': "{ TERM: 'Eterm' }",
    'TERM st': "{ TERM: 'st' }",
    'TERM terminator': "{ TERM: 'terminator' }",
    'TERM unknown': "{ TERM: 'whatever' }",
    'TERM unknown with COLORTERM': "{ TERM: 'whatever', COLORTERM: 'yes' }",
    'TERM empty with COLORTERM': "{ TERM: '', COLORTERM: 'yes' }"
  }
  const cases: Record<string, string> = {}
  for (const [label, env] of Object.entries(ENVS)) {
    cases[`getColorDepth: ${label}`] = `log(${WS}.getColorDepth.call(null, ${env}))`
    cases[`hasColors(16, env): ${label}`] = `log(${WS}.hasColors.call(null, 16, ${env}), ${WS}.hasColors.call(null, 256, ${env}), ${WS}.hasColors.call(null, 2, ${env}), ${WS}.hasColors.call(null, 2 ** 24, ${env}))`
  }
  Object.assign(cases, {
    'getColorDepth with an environment object that is a Map-like': "log(tty.WriteStream.prototype.getColorDepth.call(null, Object.create({ COLORTERM: 'truecolor' })))",
    'getColorDepth with an inherited CI variable': "log(tty.WriteStream.prototype.getColorDepth.call(null, Object.create({ CI: '1' })))",
    'getColorDepth with a null environment': `log(${WS}.getColorDepth.call(null, null))`,
    'getColorDepth with an environment that is no object': `log(${WS}.getColorDepth.call(null, 5))`,
    'getColorDepth of the stream the environment is read through': `log(${WS}.getColorDepth.call({ nothing: true }, { COLORTERM: 'truecolor' }))`,
    'the warning for FORCE_COLOR with NO_COLOR, once': `process.once('warning', (w) => log('warning', w.name, w.message)); ${WS}.getColorDepth.call(null, { FORCE_COLOR: '1', NO_COLOR: '1' }); ${WS}.getColorDepth.call(null, { FORCE_COLOR: '1', NO_COLOR: '1' })`,
    'no second warning': `process.once('warning', (w) => log('warning', w.name, w.message)); ${WS}.getColorDepth.call(null, { FORCE_COLOR: '1', NODE_DISABLE_COLORS: '1' })`,
    'hasColors with no count and an environment': `log(${WS}.hasColors.call(null, { COLORTERM: 'truecolor' }), ${WS}.hasColors.call(null, { TERM: 'xterm' }), ${WS}.hasColors.call(null, {}))`,
    'hasColors with undefined and an environment': `log(${WS}.hasColors.call(null, undefined, { TERM: 'xterm' }), ${WS}.hasColors.call(null, undefined, {}))`,
    'hasColors with a count and no environment, in the environment of this process': `log(typeof ${WS}.hasColors.call(null, 2))`,
    'hasColors with a string count': `${WS}.hasColors.call(null, '16', {})`,
    'hasColors with a fraction': `${WS}.hasColors.call(null, 1.5, {})`,
    'hasColors with one': `${WS}.hasColors.call(null, 1, {})`,
    'hasColors with zero': `${WS}.hasColors.call(null, 0, {})`,
    'hasColors with a negative count': `${WS}.hasColors.call(null, -1, {})`,
    'hasColors with NaN': `${WS}.hasColors.call(null, NaN, {})`,
    'hasColors with Infinity': `${WS}.hasColors.call(null, Infinity, {})`,
    'hasColors with a count beyond the safe integers': `${WS}.hasColors.call(null, 2 ** 53, {})`,
    'hasColors with the largest safe integer': `log(${WS}.hasColors.call(null, Number.MAX_SAFE_INTEGER, {}))`,
    'hasColors with null': `${WS}.hasColors.call(null, null, {})`,
    'hasColors with null and no environment': `log(typeof ${WS}.hasColors.call(null, null))`,
    'hasColors with an object count and an environment': `${WS}.hasColors.call(null, {}, {})`,
    'hasColors with a boolean': `${WS}.hasColors.call(null, true, {})`,
    'hasColors with an array count': `log(typeof ${WS}.hasColors.call(null, []))`,
    'hasColors with a bigint': `${WS}.hasColors.call(null, 4n, {})`,
    'hasColors and getColorDepth take no help from this': `log(${WS}.hasColors.call({ getColorDepth () { return 24 } }, 2 ** 20, {}))`,
    'hasColors length and name': `log(${WS}.hasColors.length, ${WS}.hasColors.name, ${WS}.getColorDepth.length, ${WS}.getColorDepth.name)`
  })
  besideNode(cases)

  it('reads the page\'s own process.env when no environment is given, as Node reads its own', () => {
    const env = process.env as Record<string, string | undefined>
    const saved = { FORCE_COLOR: env['FORCE_COLOR'], NO_COLOR: env['NO_COLOR'], NODE_DISABLE_COLORS: env['NODE_DISABLE_COLORS'] }
    try {
      delete env['NO_COLOR']
      delete env['NODE_DISABLE_COLORS']
      env['FORCE_COLOR'] = '3'
      expect(tty.WriteStream.prototype.getColorDepth()).toBe(24)
      expect(tty.WriteStream.prototype.hasColors(2 ** 24)).toBe(true)
      env['FORCE_COLOR'] = '2'
      expect(tty.WriteStream.prototype.getColorDepth()).toBe(8)
      expect(tty.WriteStream.prototype.hasColors(256)).toBe(true)
      expect(tty.WriteStream.prototype.hasColors(257)).toBe(false)
      expect(tty.WriteStream.prototype.hasColors()).toBe(true)
      env['FORCE_COLOR'] = '0'
      expect(tty.WriteStream.prototype.getColorDepth()).toBe(1)
      expect(tty.WriteStream.prototype.hasColors()).toBe(false)
    } finally {
      for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete env[name]; else env[name] = value }
    }
  })

  it('answers a page with no terminal variables as a terminal of two colours', () => {
    // The page's process says linux, where this test's own process is the host's (support/linux-host.ts).
    expect(asLinuxHost(() => tty.WriteStream.prototype.getColorDepth({}))).toBe(1)
    expect(asLinuxHost(() => tty.WriteStream.prototype.hasColors(2, {}))).toBe(true)
    expect(asLinuxHost(() => tty.WriteStream.prototype.hasColors(3, {}))).toBe(false)
  })
})

describe('tty.isatty', () => {
  it('is false for every descriptor and every value, as Node answers for descriptors that are no terminal', () => {
    for (const fd of [0, 1, 2, 3, 99, -1, 1.5, NaN, 2 ** 31, '1', null, undefined]) {
      expect(tty.isatty(fd as number)).toBe(false)
    }
  })
})
