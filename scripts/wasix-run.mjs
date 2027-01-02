#!/usr/bin/env node
// Runs a WASIX program on this host in plain Node:
//   node scripts/wasix-run.mjs [--dir <folder>] [--unmarked] [--env K=V] [--cwd /p] [--serve <folder>] [--ship <folder>] [--tty] [--fd3] [--members] [--real-names] [--host-process] [--argv0 <name>] [--path <p>] [--folds windows|macos] [--engine-stack <MiB>] <program.wasm> [args]
// --ship gives the program the files of a folder as a page's `inPage.files` does: read-only, those in its `usr/` below `/usr/`, the others in the program's `/`.
// The folder is the program's `/` (a new empty one without --dir); a symbolic link in it that leads out of it is refused. Every program in it is marked as one that may run, which reads
// through all of it: --unmarked leaves that out, for a large folder whose programs start no others. ORIVON_WASIX_TRACE=1 prints each call with its
// arguments and what it answered on stderr; ORIVON_WASIX_COUNT=1 says at the end how many of each there were, as `calls: {..}`.
// ORIVON_WASIX_NOTES=1 prints what the host has to say (where a program crashed, what it does otherwise than Linux) on stderr: in a tab that goes to the
// page's console. Without it only a terminal gets it, so that stderr read by a script or a test is the program's own.
// ORIVON_WASIX_STALL=<seconds> writes what every thread waits for there once nothing has moved for that long, and at each
// SIGUSR2.
// --members gives it a browser with the newer calls of `orivon.net`: multicast groups, this computer's addresses, a UDP
// socket that is told of a closed port, and DNS records, answered from a table (tests/support/fake-dns.ts, the zone
// `records.test`), so that no name server is asked; --real-names is --members with this computer's name servers asked
// instead. Its listeners and UDP sockets are IPv4 alone.
// --folds has the folder's disk take `A` for `a`, as that system's does, and the browser be on that system.
// --fd3 passes this process's own descriptor 3 on, a two-way stream as `spawn` with `stdio[3] = 'overlapped'` makes one: the
// program has a stream there too, as one a site starts with 'pipe'. The two are the same but on Windows, where one made with
// 'pipe' waits for a read before it writes, and where closing one way closes the other. Once the program has ended, a
// stream that takes nothing for ORIVON_WASIX_FD3_SECONDS (60) is left, with a word on stderr.
// On Windows, a caller on a Node with libuv 1.51 (24.11) takes that stream with 'data' and never pauses it (`for await`
// does): its own read of a pipe paused and read again can stop the caller for good.
// --engine-stack is the engine's stack for the calls of each thread, 8 MiB without it: a program that recurses deeper than that
// and dies of "call stack" needs more. Windows takes all of it from the computer for each thread.
// It ends its programs when it is told to end (SIGTERM, SIGINT, SIGHUP) or the process that started it goes, so nothing
// is left behind holding a port. Windows tells neither.

import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'

// An older engine lacks what the guests need and fails on a flag it does not know, which says nothing of the cause.
if (Number(process.versions.node.split('.')[0]) < 22) {
  process.stderr.write(`wasix-run: needs Node 22 or newer (24 or newer for every program); this is Node ${process.versions.node}\n`)
  process.exit(1)
}

const root = fileURLToPath(new URL('../', import.meta.url))
// An installed package carries the kernel and the guest built (dist/wasix-run/) and no tsconfig.json; a checkout builds
// them from the sources, so that a change needs no build step.
const installed = !existsSync(join(root, 'tsconfig.json'))
const harness = join(root, 'src/shim/wasix/tests/support/run-program.ts')
// The harness is bundled into a temporary folder, so it is told where this checkout's packaged programs are.
process.env.ORIVON_WASIX_PACKAGED = join(root, 'src/shim/wasix/programs')

/** Each file below `folder`, by the path a program finds it at. */
function shippedFrom (folder) {
  return Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
    const file = join(entry.parentPath, entry.name)
    const path = relative(folder, file).split(sep).join('/')
    return [path.startsWith('usr/') ? `/${path}` : path, new Uint8Array(readFileSync(file))]
  }))
}

function usage () {
  process.stderr.write('usage: wasix-run.mjs [--dir <folder>] [--unmarked] [--env K=V] [--cwd /p] [--serve <folder>] [--ship <folder>] [--tty] [--fd3] [--members] [--real-names] [--host-process] [--argv0 <name>] [--path <p>] [--folds windows|macos] [--engine-stack <MiB>] <program.wasm> [args]\n')
  process.exit(64)
}

const options = { env: [] }
const argv = process.argv.slice(2)
let at = 0
for (; at < argv.length && argv[at].startsWith('--'); at++) {
  const flag = argv[at]
  if (flag === '--') { at++; break }
  if (flag === '--members') { options.members = true; continue }
  if (flag === '--real-names') { options.members = options.realNames = true; continue }
  if (flag === '--unmarked') { options.unmarked = true; continue }
  if (flag === '--fd3') { options.ipc = true; continue }
  if (flag === '--host-process') { options.hostProcess = true; continue }
  if (flag === '--tty') { options.terminal = { columns: process.stdout.columns ?? 80, rows: process.stdout.rows ?? 24 }; continue }
  const value = argv[++at]
  if (value === undefined) usage()
  if (flag === '--dir') options.dir = value
  else if (flag === '--env') options.env.push(value)
  else if (flag === '--cwd') options.cwd = value
  else if (flag === '--serve') options.serve = value
  else if (flag === '--ship') options.ship = shippedFrom(value)
  else if (flag === '--argv0') options.argv0 = value
  else if (flag === '--path') options.path = value
  else if (flag === '--folds' && ['windows', 'macos'].includes(value)) options.folds = value
  else if (flag === '--engine-stack' && /^[1-9]\d{0,3}$/.test(value)) options.engineStackMb = Number(value)
  else usage()
}
const file = argv[at]
if (file === undefined) usage()
// A folder that is not there would give the program an empty disk, and a file that is named as one ends in a stack trace.
if (options.dir !== undefined && statSync(options.dir, { throwIfNoEntry: false })?.isDirectory() !== true) {
  process.stderr.write(`wasix-run: --dir ${options.dir}: no such folder\n`)
  process.exit(1)
}
if (process.env.ORIVON_WASIX_STALL !== undefined) {
  options.env.push(`ORIVON_WASIX_STALL=${process.env.ORIVON_WASIX_STALL}`)
  process.on('SIGUSR2', () => { if (kernel !== undefined) process.stderr.write(kernel.report()) })
}
options.args = [options.argv0 ?? file, ...argv.slice(at + 1)]

/** A line for each source file under `folder` and when it last changed: what a built bundle is named after. */
function sources (folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules') return []
    const path = join(folder, entry.name)
    return entry.isDirectory() ? sources(path) : [`${path} ${statSync(path).mtimeMs}`]
  })
}

/**
 * The kernel and the guest's script, built once for each state of the sources. Several runs may build at once: each
 * builds in a folder of its own and renames it into place, so none ever reads a half-written file.
 */
async function bundledHarness () {
  if (installed) return load(join(root, 'dist/wasix-run'))
  const { default: esbuild } = await import('esbuild')
  const { buildGuest } = await import('../src/shim/wasix/tests/support/guest-bundle.mjs')
  const key = createHash('sha256').update([root, ...sources(join(root, 'src'))].join('\n')).digest('hex').slice(0, 16)
  // One for each user of this computer: what is loaded from it runs as whoever loads it.
  const folder = join(tmpdir(), `orivon-wasix-run-${process.getuid?.() ?? 'own'}-${key}`)
  let building
  if (!isMine(folder)) {
    building = mkdtempSync(`${folder}-`)
    await esbuild.build({ entryPoints: [harness], bundle: true, platform: 'node', format: 'esm', target: 'es2022', outfile: join(building, 'harness.mjs'), logLevel: 'error', absWorkingDir: root })
    writeFileSync(join(building, 'guest.js'), await buildGuest(esbuild))
    try {
      renameSync(building, folder)
    } catch {
      // Another run of this user's renamed its own, built from the same sources, first. A folder that is not theirs stays unread.
      if (!isMine(folder)) return load(building)
      rmSync(building, { recursive: true, force: true })
    }
  }
  return load(folder)
}

/** A folder, not a link to one, that this user made and no other may write in. */
function isMine (folder) {
  const found = lstatSync(folder, { throwIfNoEntry: false })
  if (found?.isDirectory() !== true) return false
  return process.getuid === undefined || (found.uid === process.getuid() && (found.mode & 0o022) === 0)
}

async function load (folder) {
  return { module: await import(pathToFileURL(join(folder, 'harness.mjs')).href), guestSource: readFileSync(join(folder, 'guest.js'), 'utf8') }
}

/** stdin, passed through, read only as fast as the program takes it. */
function standardInput (InputQueue) {
  const queue = new InputQueue()
  process.stdin.on('data', (chunk) => {
    queue.push(new Uint8Array(chunk))
    if (queue.available > 1 << 20) process.stdin.pause()
  })
  process.stdin.on('end', () => queue.end())
  process.stdin.on('error', () => queue.end())
  queue.onChange(() => { if (queue.available <= 1 << 20 && !queue.ended) process.stdin.resume() })
  return queue
}

/** Descriptor 3 of this process. Asked before anything else opens one, since the number may then be Node's own. */
function descriptorThree () {
  try {
    const about = fstatSync(3)
    // Windows says nothing of a pipe but that it is there.
    if (about.isSocket() || (process.platform === 'win32' && !about.isFile())) return new Socket({ fd: 3, readable: true, writable: true, allowHalfOpen: true })
  } catch {}
  process.stderr.write('wasix-run: --fd3 needs a two-way stream at descriptor 3 of this process, as spawn(..., { stdio: [0, 1, 2, \'overlapped\'] }) gives one\n')
  process.exit(64)
}

/** Joins `outer` to the program's stream, each way only as fast as the other end takes it. Resolves once all the program wrote is out. */
async function joinStream (outer, program) {
  outer.on('data', (chunk) => {
    outer.pause()
    program.write(new Uint8Array(chunk)).then(() => { outer.resume() }, () => { outer.resume() })
  })
  outer.on('end', () => { program.end() })
  let gone = false
  const lost = new Promise((resolve) => {
    outer.on('error', () => {})
    // A pipe that breaks (a failed write, or unread bytes left at its close) gives no 'end': the program's reads end here.
    outer.on('close', () => { gone = true; program.end(); program.cancel(); resolve() })
  })
  while (!gone) {
    const part = await program.read(1 << 16)
    if (part.length === 0) break
    await Promise.race([lost, new Promise((resolve) => { outer.write(part, () => { resolve() }) })])
  }
  if (!gone) await Promise.race([lost, new Promise((resolve) => { outer.end(resolve) })])
}

/**
 * Waits for the program's last words to be out of the stream at descriptor 3. Once the program has ended, a stream that
 * takes nothing for a while would keep this process for ever (a Windows pipe can): it is left, and that is said.
 */
async function takenOrStill (done, stream) {
  const seconds = Number(process.env.ORIVON_WASIX_FD3_SECONDS) || 60
  const taken = () => stream.bytesWritten - stream.writableLength
  let last = taken()
  let timer
  const still = new Promise((resolve) => {
    timer = setInterval(() => {
      const now = taken()
      if (now === last) resolve(true)
      last = now
    }, seconds * 1000)
  })
  if (await Promise.race([done.then(() => false), still])) {
    process.stderr.write(`wasix-run: the stream at descriptor 3 took nothing for ${seconds} s after the program ended: ${stream.writableLength} bytes or more of it are lost\n`)
  }
  clearInterval(timer)
}

const write = (stream) => (data) => new Promise((resolve) => { stream.write(data, () => resolve()) })
// A reader that goes away must end the program, not crash the runner.
process.stdout.on('error', () => process.exit(141))

let kernel
let toldToEnd
const replaces = typeof process.execve === 'function' && process.platform !== 'win32'
/**
 * Leaves at once with `status`, where this Node can replace its process; returns where it cannot. Node joins its compiler threads before it ends, and the engine may still be optimising a large
 * program that has already ended: many seconds of nothing on a busy computer. Replacing this process drops them.
 */
function replace (status) {
  if (!replaces) return
  process.removeAllListeners('warning')
  // Node clears a flag on the three standard descriptors first, and throws where one was closed with stdin.
  try { process.execve('/bin/sh', ['sh', '-c', `exit ${status & 255}`], {}) } catch {}
}
/** Ends every program, so that the run finishes as one whose program ended, and answers `status`. */
function end (status) {
  if (toldToEnd !== undefined) return
  toldToEnd = status
  kernel?.close()
  // Output nobody takes must not keep this process.
  setTimeout(() => { replace(status); process.exit(status) }, 2000).unref()
  // Nor may anything else, this thread at work included.
  watcher.postMessage('ends')
}
// --host-process: the first program has this process's number, and what is signalled here is delivered to it, so that a test
// harness that starts, signals and waits for a server does so as it does a native one.
if (options.hostProcess) {
  for (const [signal, number] of [['SIGHUP', 1], ['SIGINT', 2], ['SIGQUIT', 3], ['SIGUSR1', 10], ['SIGUSR2', 12], ['SIGTERM', 15], ['SIGCONT', 18]]) {
    process.on(signal, () => {
      const first = kernel?.processes.get(process.pid)
      if (first === undefined || first.status !== undefined) end(128 + number)
      else kernel.sendSignal(first, number)
    })
  }
} else {
  for (const [signal, status] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => end(status))
}

/** Looks for the parent from a thread of its own, which still ends the process when the first one is too busy to. */
function watchParent () {
  const watcher = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const die = () => setTimeout(() => process.kill(process.pid, 'SIGKILL'), 5000)
    parentPort.on('message', die)
    const looking = setInterval(() => {
      if (process.ppid === workerData) return
      clearInterval(looking)
      parentPort.postMessage('gone')
      die()
    }, 500)
  `, { eval: true, workerData: process.ppid })
  watcher.on('message', () => end(129))
  watcher.unref()
  return watcher
}
const watcher = watchParent()

const three = options.ipc === true ? descriptorThree() : undefined
let joined
const counts = process.env.ORIVON_WASIX_COUNT === '1' ? {} : undefined
// What the host says goes to the console, here as in a page.
const notes = process.env.ORIVON_WASIX_NOTES === '1' || process.stderr.isTTY === true
if (!notes) for (const level of ['debug', 'info', 'log', 'warn', 'error', 'trace']) console[level] = () => {}
else console.log = console.info = console.debug = console.error // Never on the stdout of the program.
const { module, guestSource } = await bundledHarness()
/** Runs `stty` on this process's terminal, and gives what it says; undefined where there is none (Windows). */
function stty (...args) {
  const { status, stdout } = spawnSync('stty', args, { stdio: ['inherit', 'pipe', 'ignore'] })
  return status === 0 ? String(stdout).trim() : undefined
}

/** The modes of this process's terminal as Linux's `stty -g` writes them: four flags, then the control characters. */
function terminalModes () {
  const parts = process.platform === 'linux' ? stty('-g')?.split(':').map((part) => parseInt(part, 16)) : undefined
  return parts === undefined || parts.length < 4 + 17 || parts.some(Number.isNaN) ? undefined : parts
}

// In a terminal the program's own line editing and Ctrl-C are what run, so this one passes each key as it is typed. The
// program's terminal starts with the modes this one had, which then adds nothing to what the program writes.
const inTerminal = options.terminal !== undefined && process.stdin.isTTY === true
const modes = inTerminal ? terminalModes() : undefined
if (inTerminal) {
  process.stdin.setRawMode(true)
  if (modes !== undefined) stty('-opost')
}
const ahead = modes === undefined ? undefined : typedAhead(modes)

/**
 * What was typed before, which this terminal has shown already: whole lines, where an end of file is a zero byte now that
 * lines are off.
 */
function typedAhead ([, , , lflag, ...characters]) {
  const [ICANON, VEOF] = [2, 4]
  const typed = new Uint8Array(4096)
  let descriptor
  try {
    descriptor = openSync('/dev/tty', constants.O_RDONLY | constants.O_NONBLOCK)
    return typed.subarray(0, readSync(descriptor, typed)).map((byte) => byte === 0 && (lflag & ICANON) !== 0 ? characters[VEOF] : byte)
  } catch {
    return undefined // Nothing was, or this terminal is not the one this process belongs to.
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}
if (options.terminal !== undefined) process.stdout.on('resize', () => {
  if (kernel !== undefined) module.terminalOf(kernel)?.resize({ columns: process.stdout.columns, rows: process.stdout.rows })
})
/** What this process has at its descriptors 0, 1 and 2, as preview1's filetypes: a file, a device, or neither. */
function standardTypes () {
  return [0, 1, 2].map((fd) => {
    try {
      const about = fstatSync(fd)
      // The input reaches the program as a stream, which cannot seek: a redirected file said to be one fails every program
      // that seeks in a file, as Java does before it reads.
      if (about.isFile()) return fd === 0 ? undefined : 4
      return about.isCharacterDevice() ? 2 : undefined
    } catch { return undefined }
  })
}

/** The program's bytes. A path that cannot be read ends here with the shell's words for it and its status. */
function programBytes () {
  try {
    return new Uint8Array(readFileSync(file))
  } catch (error) {
    const why = { ENOENT: 'No such file or directory', EISDIR: 'Is a directory', EACCES: 'Permission denied' }[error.code]
    if (why === undefined) throw error
    process.stderr.write(`wasix-run: ${file}: ${why}\n`)
    process.exit(error.code === 'ENOENT' ? 127 : 126)
  }
}

const bytes = programBytes()
let result
const input = standardInput(module.InputQueue)
try {
  result = await module.runProgram(bytes, {
    quickDisk: true,
    // As a site numbers its programs: 1 is init's, and kill(-1) would be its group.
    pid: options.hostProcess ? process.pid : 2,
    parentPid: options.hostProcess ? process.ppid : process.pid,
    ...options,
    guestSource,
    readFrom: file,
    onStart: (running) => {
      kernel = running
      if (three !== undefined) joined = joinStream(three, running.ipc)
      if (toldToEnd !== undefined) kernel.close()
      if (modes === undefined) return
      const { discipline } = module.terminalOf(running).tty
      const [iflag, oflag, cflag, lflag, ...characters] = modes
      const cc = new Uint8Array(discipline.modes.cc)
      cc.set(characters.slice(0, cc.length))
      const own = { ...discipline.modes, iflag, oflag, cflag, lflag, cc }
      if (ahead !== undefined) {
        const ECHO = 0o10
        discipline.setModes({ ...own, lflag: lflag & ~ECHO })
        input.push(ahead)
      }
      discipline.setModes(own)
    },
    stdin: input,
    ...(options.terminal === undefined ? { standardTypes: standardTypes() } : {}),
    stdout: write(process.stdout),
    stderr: write(process.stderr),
    stalled: (report) => { process.stderr.write(report) },
    ...(process.env.ORIVON_WASIX_TRACE === '1' ? { trace: (line) => process.stderr.write(`${line}\n`) } : {}),
    ...(counts === undefined ? {} : { counted: (name) => { counts[name] = (counts[name] ?? 0) + 1 } })
  })
} catch (error) {
  // The number is NOEXEC: bytes that no engine here runs, as a shell reports them.
  if (error?.errno !== 45) throw error
  process.stderr.write(`wasix-run: ${file}: cannot execute: ${error.message}\n`)
  process.exitCode = 126
}
if (counts !== undefined) process.stderr.write(`calls: ${JSON.stringify(counts)}\n`)
// The kernel reports the end without waiting for its output to be taken, and replacing this process below would drop it.
await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((resolve) => { stream.write('', () => resolve()) })))
if (joined !== undefined) await takenOrStill(joined, three)
three?.destroy()
// Replacing this process needs the three standard descriptors, and destroying a stdin that is a file closes its one.
if (!replaces || process.stdin.isTTY) process.stdin.destroy()
if (result !== undefined) process.exitCode = result.signal === null ? result.code : 128 + result.signal
if (toldToEnd !== undefined) process.exitCode = toldToEnd
if (inTerminal) process.stdin.setRawMode(false)
// Where it returns, this process ends by itself with the same status.
replace(process.exitCode ?? 0)
