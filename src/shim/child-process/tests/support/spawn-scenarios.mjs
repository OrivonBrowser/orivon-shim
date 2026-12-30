// What a parent sees when it starts a program with each option, written once and run twice: by Node on Linux over the
// native build of wasix/tests/fixtures/linux-spawn.c, which records spawn-scenarios.expected.json, and by this shim over
// its WASIX build (../wasix-program.test.ts).
//
//   cc -O1 src/shim/wasix/tests/fixtures/linux-spawn.c -o /tmp/linux-spawn
//   unshare -Upif --map-current-user --mount-proc node src/shim/child-process/tests/support/spawn-scenarios.mjs /tmp/linux-spawn
//   node src/shim/child-process/tests/support/spawn-scenarios.mjs /tmp/linux-spawn options
//
// The sandbox keeps the signals one scenario sends a group inside it. `options` is recorded again outside it: a user
// namespace with one user answers EINVAL where Linux answers an ordinary user EPERM.

/** Everything a child did, once it closed. */
function watched (child, streams = {}) {
  const seen = { events: [], stdout: '', stderr: '' }
  child.on('spawn', () => seen.events.push('spawn'))
  child.on('exit', (code, signal) => seen.events.push(`exit ${code} ${signal}`))
  child.on('error', (error) => seen.events.push(`error ${error.code} ${error.errno} ${error.syscall}`))
  child.stdout?.on('data', (data) => { seen.stdout += data })
  child.stderr?.on('data', (data) => { seen.stderr += data })
  for (const [name, stream] of Object.entries(streams)) {
    seen[name] = ''
    stream.on('data', (data) => { seen[name] += data })
  }
  seen.closed = new Promise((resolve) => child.on('close', (code, signal) => { seen.events.push(`close ${code} ${signal}`); resolve() }))
  return seen
}

const done = async (seen) => { await seen.closed; delete seen.closed; return seen }
const until = (check) => new Promise((resolve) => { const step = () => { if (check()) resolve(); else setTimeout(step, 10) }; step() })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function refused (run) {
  try {
    run()
    return 'no error'
  } catch (error) {
    return `${error.name} ${error.code} ${error.errno ?? ''}`.trim()
  }
}

export const SCENARIOS = {
  async argv0 ({ spawn }, program) {
    const { stdout } = await done(watched(spawn(program, ['argv0'], { argv0: 'by another name' })))
    // Waited for too: a child still starting when the scenario ends would start in a page already taken away.
    const second = spawn(program, ['argv0'], { argv0: 'x' })
    await done(watched(second))
    return [stdout, second.spawnargs]
  },

  async pipes ({ spawn }, program) {
    const child = spawn(program, ['duplex'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'overlapped'] })
    const seen = watched(child, { three: child.stdio[3], five: child.stdio[5] })
    child.stdio[3].write('hello\n')
    child.stdio[4].end('through four')
    return { ...await done(seen), length: child.stdio.length }
  },

  async flood ({ spawn }, program) {
    const child = spawn(program, ['flood'], { stdio: ['ignore', 'ignore', 'inherit', 'pipe'] })
    let length = 0
    child.stdio[3].on('data', (data) => { length += data.length })
    const seen = await done(watched(child))
    return { ...seen, length }
  },

  async unread ({ spawn }, program) {
    // Nobody reads descriptor 3: the child still ends and closes.
    const seen = await done(watched(spawn(program, ['write3'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] })))
    return seen.events
  },

  async closed ({ spawn }, program) {
    const stdio = ['ignore', 'pipe', 'pipe', 'ignore', undefined, 'pipe']
    return (await done(watched(spawn(program, ['types'], { stdio })))).stdout
  },

  async ipc ({ spawn }, program) {
    const child = spawn(program, ['ipc'], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    const seen = watched(child)
    const messages = []
    child.on('message', (message) => { messages.push(message) })
    child.on('internalMessage', (message) => { messages.push({ internal: message }) })
    child.on('disconnect', () => { seen.events.push('disconnect') })
    const connected = child.connected
    await until(() => messages.length >= 1)
    child.send({ n: 1 })
    child.send('bye')
    await done(seen)
    return { ...seen, messages: messages.filter((message) => message.internal === undefined), connected, after: child.connected }
  },

  async ipcDisconnect ({ spawn }, program) {
    const child = spawn(program, ['ipc'], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    const seen = watched(child)
    child.once('message', () => { child.send({ last: true }); child.disconnect() })
    child.on('disconnect', () => { seen.events.push('disconnect') })
    // Node emits no 'close' after a disconnect of the parent's own, so this waits for the exit and the output.
    await until(() => seen.events.some((event) => event.startsWith('exit')) && seen.stdout.includes('channel closed'))
    return { events: seen.events.filter((event) => !event.startsWith('close')), stdout: seen.stdout, connected: child.connected }
  },

  async group ({ spawn, kill }, program) {
    const child = spawn(program, ['group'], { detached: true })
    const seen = watched(child)
    await until(() => seen.stdout.includes('ready'))
    kill(-child.pid, 'SIGTERM')
    return await done(seen)
  },

  async noGroup ({ spawn, kill }, program) {
    const child = spawn(program, ['tick'])
    const seen = watched(child)
    await until(() => seen.stdout.includes('ready'))
    const group = refused(() => kill(-child.pid, 'SIGTERM'))
    child.kill('SIGKILL')
    return { ...await done(seen), group }
  },

  async stopped ({ spawn }, program) {
    const child = spawn(program, ['tick'])
    const seen = watched(child)
    await until(() => seen.stdout.includes('ready'))
    const sent = [child.kill('SIGSTOP'), child.kill('SIGTERM')]
    await sleep(300)
    const whileStopped = [...seen.events]
    child.kill('SIGCONT')
    return { sent, whileStopped, ...await done(seen) }
  },

  async stoppedKill ({ spawn }, program) {
    const child = spawn(program, ['tick'])
    const seen = watched(child)
    await until(() => seen.stdout.includes('ready'))
    child.kill('SIGSTOP')
    await sleep(100)
    child.kill('SIGKILL')
    return await done(seen)
  },

  async files ({ spawn, fs }, program) {
    await fs.writeFileSync('in.txt', 'from a file\n')
    const input = await fs.openSync('in.txt', 'r')
    const output = await fs.openSync('out.txt', 'w')
    const events = (await done(watched(spawn(program, ['cat'], { stdio: [input, output, 'pipe'] })))).events
    await done(watched(spawn(program, ['both'], { stdio: ['ignore', output, output] })))
    await done(watched(spawn(program, ['write3'], { stdio: ['ignore', 'pipe', 'pipe', output] })))
    await fs.closeSync(input)
    await fs.closeSync(output)
    return { events, text: await fs.readFileSync('out.txt', 'utf8') }
  },

  async streams ({ spawn }, program) {
    const first = spawn(program, ['both'])
    const second = spawn(program, ['cat'], { stdio: [first.stdout, 'pipe', 'pipe'] })
    return (await done(watched(second))).stdout
  },

  async dispose ({ spawn }, program) {
    const child = spawn(program, ['tick'])
    const seen = watched(child)
    await until(() => seen.stdout.includes('ready'))
    child[Symbol.dispose]()
    return (await done(seen)).events
  },

  async options ({ spawn, uid, gid }, program) {
    const run = async (options) => (await done(watched(spawn(program, ['who'], options)))).stdout
    return {
      own: await run({ uid, gid }),
      windows: await run({ windowsHide: true, windowsVerbatimArguments: true, detached: false }),
      root: refused(() => spawn(program, ['who'], { uid: 0 })),
      rootGroup: refused(() => spawn(program, ['who'], { gid: 0 })),
      detached: refused(() => spawn(program, ['who'], { detached: 'yes' })),
      hide: refused(() => spawn(program, ['who'], { windowsHide: 1 })),
      verbatim: refused(() => spawn(program, ['who'], { windowsVerbatimArguments: 'no' })),
      serialization: refused(() => spawn(program, ['who'], { serialization: 'xml' }))
    }
  },

  async errors ({ spawn }, program) {
    const missing = await done(watched(spawn(`${program}-absent`, ['x'])))
    return {
      missing: missing.events.map((event) => event.replace(program, '<program>')),
      tooBig: refused(() => spawn(program, ['x'.repeat(200000)])),
      tooBigEnv: refused(() => spawn(program, [], { env: { A: 'x'.repeat(200000) } }))
    }
  }
}

export async function runScenarios (api, program, names = Object.keys(SCENARIOS)) {
  const results = {}
  for (const name of names) {
    let timer
    const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`the scenario ${name} did not end`)), 20000) })
    results[name] = await Promise.race([SCENARIOS[name](api, program), late]).finally(() => clearTimeout(timer))
  }
  return results
}

// Run by Node: record what Linux does.
if (globalThis.process?.argv[1]?.endsWith('spawn-scenarios.mjs') === true) {
  const [{ spawn }, fs, { tmpdir }, { join }, { fileURLToPath }] = await Promise.all(['node:child_process', 'node:fs', 'node:os', 'node:path', 'node:url'].map((name) => import(name)))
  const program = process.argv[2]
  const expected = join(fileURLToPath(new URL('.', import.meta.url)), 'spawn-scenarios.expected.json')
  process.chdir(fs.mkdtempSync(join(tmpdir(), 'spawn-scenarios-')))
  const api = { spawn, fs, kill: (pid, signal) => process.kill(pid, signal), uid: process.getuid(), gid: process.getgid() }
  const names = process.argv.slice(3)
  const kept = names.length === 0 ? {} : JSON.parse(fs.readFileSync(expected, 'utf8'))
  fs.writeFileSync(expected, `${JSON.stringify({ ...kept, ...await runScenarios(api, program, names.length === 0 ? undefined : names) }, null, 2)}\n`)
}
