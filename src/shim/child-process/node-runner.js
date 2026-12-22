// What `node -e`, `-p`, `-` and `node <file of the site's folder>` run in, served
// by the site as orivon-node.js and started as a forked child (node-program.ts).
// Plain JavaScript with no imports, since the site serves it as it stands: it
// reaches Node's modules through the child's own `require`.

const proc = globalThis.process
const spec = JSON.parse(proc.argv[2])
const nodeRequire = globalThis.require

// The signals a program listens for are told to the parent, which then delivers them (child-signals-install.ts does this for a bundle).
const INSTALLED = Symbol.for('orivon.child_process.signals')
if (!proc[INSTALLED] && typeof proc.send === 'function') {
  proc[INSTALLED] = true
  const send = proc.send
  const emit = proc.emit
  const handled = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR2', 'SIGBREAK']
  const report = (signal, listening) => { if (proc.connected) send.call(proc, { cmd: 'NODE_ORIVON_SIGNALS', signal, listening }) }
  proc.emit = function (event, ...args) {
    const message = args[0]
    if (event === 'internalMessage' && message?.cmd === 'NODE_ORIVON_SIGNAL') return emit.call(proc, message.signal, message.signal)
    return emit.call(proc, event, ...args)
  }
  proc.on('newListener', (event) => { if (handled.includes(event) && proc.listenerCount(event) === 0) report(event, true) })
  proc.on('removeListener', (event) => { if (handled.includes(event) && proc.listenerCount(event) === 0) report(event, false) })
}

if (!spec.ipc) {
  // Node gives a child started with no channel none of the channel's members.
  for (const name of ['send', 'connected', 'channel', 'disconnect']) proc[name] = undefined
}

proc.argv = [spec.execPath, ...(spec.script === undefined ? [] : [spec.script]), ...spec.args]
proc.execArgv = spec.execArgv

const path = nodeRequire('path')
const fs = nodeRequire('fs')

const load = (name) => import(/* @vite-ignore */ new URL(name, spec.origin).href)

function compile (source, filename, loaded) {
  const require = nodeRequire('module').createRequire(filename)
  const module = { id: filename, filename, exports: {}, loaded: false, children: [], paths: [] }
  if (loaded) require.main = module
  const text = source.startsWith('#!') ? `//${source}` : source
  const run = new Function('exports', 'require', 'module', '__filename', '__dirname', `${text}\n//# sourceURL=${filename}`)
  return () => { run.call(module.exports, module.exports, require, module, filename, path.dirname(filename)) }
}

/** The program of a string, run as a script: its names are the process's globals, as `node -e`'s are. */
function evaluate (source) {
  const cwd = proc.cwd()
  const require = nodeRequire('module').createRequire(`${cwd}/[eval]`)
  Object.assign(globalThis, { require, module: { exports: {} }, __filename: '[eval]', __dirname: '.' })
  globalThis.exports = globalThis.module.exports
  if (spec.check) { new Function(source); return undefined }
  return (0, eval)(source)
}

async function runModule (source) {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  try {
    await import(/* @vite-ignore */ url)
  } catch (error) {
    // An engine that imports no blob: URL imports the same text as a data: URL.
    if (error?.code !== 'ERR_UNSUPPORTED_ESM_URL_SCHEME') throw error
    await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function runString (source) {
  if (spec.module) return await runModule(source)
  const result = evaluate(source)
  if (spec.print) console.log(result)
}

function readStdin () {
  return new Promise((resolve) => {
    const chunks = []
    // Nothing else holds the child while the program comes.
    const hold = setInterval(() => {}, 1000)
    proc.stdin.on('data', (chunk) => chunks.push(chunk))
    proc.stdin.on('end', () => { clearInterval(hold); resolve(chunks.join('')) })
  })
}

const MODULE_SYNTAX = /^\s*(import\s*[\w*{'"]|export\s+[\w*{])/m

async function resolveScript (given) {
  for (const candidate of [given, `${given}.js`, `${given}.json`, path.join(given, 'index.js')]) {
    const stat = await fs.promises.stat(candidate).catch(() => undefined)
    if (stat?.isFile()) return candidate
  }
  return undefined
}

function moduleNotFound (name) {
  return Object.assign(new Error(`Cannot find module '${name}'`), { code: 'MODULE_NOT_FOUND', requireStack: [] })
}

async function runFile (given) {
  const file = await resolveScript(given)
  if (file === undefined) {
    // A script the site serves rather than one in its folder.
    const response = await fetch(new URL(given, spec.origin)).catch(() => undefined)
    if (response?.ok !== true || (response.headers.get('content-type') ?? '').includes('text/html')) throw moduleNotFound(given)
    if (!spec.check) await load(given)
    return
  }
  const source = await fs.promises.readFile(file, 'utf8')
  proc.argv[1] = file
  if (spec.check) { new Function(source.startsWith('#!') ? `//${source}` : source); return }
  if (file.endsWith('.mjs') || (!file.endsWith('.cjs') && MODULE_SYNTAX.test(source))) { await runModule(source); return }
  compile(source, file, true)()
}

for (const name of spec.requires) {
  const require = nodeRequire('module').createRequire(`${proc.cwd()}/[require]`)
  require(name)
}
for (const name of spec.imports) await load(name)

if (spec.source !== undefined) await runString(spec.source)
else if (spec.script !== undefined) await runFile(spec.script)
else await runString(await readStdin())
