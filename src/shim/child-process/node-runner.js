// What `node -e`, `-p`, `-` and `node <file of the site's folder>` run in, served
// by the site as orivon-node.js and started as a forked child (node-program.ts).
// Plain JavaScript with no imports, since the site serves it as it stands: it
// reaches Node's modules through the child's own `require`.

const proc = globalThis.process
const spec = JSON.parse(proc.argv[2])
const nodeRequire = globalThis.require

if (!spec.ipc) {
  // Node gives a child started with no channel none of the channel's members.
  for (const name of ['send', 'connected', 'channel', 'disconnect']) proc[name] = undefined
}

proc.argv = [spec.execPath, ...(spec.script === undefined ? [] : [spec.script]), ...spec.args]
proc.execArgv = spec.execArgv

const path = nodeRequire('path')
const fs = nodeRequire('fs')

/** `name` against the site; an http(s) address on another origin is refused, as Node refuses to import one. */
function siteAddress (name, asked = name) {
  const url = new URL(name, spec.origin)
  if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== new URL(spec.origin).origin) throw moduleNotFound(asked)
  return url.href
}

const load = (name) => import(/* @vite-ignore */ siteAddress(name))

/** An ES module of the folder, by Node's own rules: what it imports is found from where it is. */
async function loadFile (file) {
  const native = (address) => import(/* @vite-ignore */ address)
  const address = nodeRequire('url').pathToFileURL(file).href
  // The loader of the app's files, which a `module` that is the engine's own has no need of.
  await (nodeRequire('module')[Symbol.for('orivon.module.import')] ?? ((load, url) => load(url)))(native, address)
}

/** `--import`: a file of the folder, a package there, or else what the site serves. */
async function preload (name) {
  const file = /^(\.{0,2}\/|file:)/.test(name) ? name.startsWith('file:') ? nodeRequire('url').fileURLToPath(name) : path.resolve(proc.cwd(), name) : undefined
  if (file !== undefined && (await fs.promises.stat(file).catch(() => undefined))?.isFile()) await loadFile(file)
  else await load(name)
}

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

/** `-p`: a promise that is settled already shows what it holds, which nothing in the page can look up. */
async function print (result) {
  if (!(result instanceof Promise)) { console.log(result); return }
  const waits = {}
  const held = await Promise.race([result.then((value) => ({ value }), () => waits), Promise.resolve().then(() => {}).then(() => waits)])
  if (held === waits) { console.log(result); return }
  const text = nodeRequire('util').inspect(held.value)
  console.log(text.includes('\n') || text.length > 60 ? `Promise {\n  ${text.replaceAll('\n', '\n  ')}\n}` : `Promise { ${text} }`)
}

async function runString (source) {
  if (spec.module) return await runModule(source)
  const result = evaluate(source)
  if (spec.print) await print(result)
}

function readStdin () {
  return new Promise((resolve) => {
    const chunks = []
    // Nothing else holds the child while the program comes.
    const hold = setInterval(() => {}, 1000)
    proc.stdin.on('data', (chunk) => chunks.push(chunk))
    proc.stdin.on('end', () => { clearInterval(hold); resolve(nodeRequire('buffer').Buffer.concat(chunks).toString('utf8')) })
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
    // A backslash, a tab, a line break, `?` and `#` are part of a file's name, not of an address.
    const address = siteAddress(given.replace(/[\\\t\n\r?#]/g, encodeURIComponent), given)
    const response = await fetch(address).catch(() => undefined)
    if (response?.ok !== true || (response.headers.get('content-type') ?? '').includes('text/html')) throw moduleNotFound(given)
    if (!spec.check) await load(address)
    return
  }
  const source = await fs.promises.readFile(file, 'utf8')
  proc.argv[1] = path.resolve(proc.cwd(), given)
  if (spec.check) { new Function(source.startsWith('#!') ? `//${source}` : source); return }
  if (file.endsWith('.mjs') || (!file.endsWith('.cjs') && MODULE_SYNTAX.test(source))) { await loadFile(file); return }
  compile(source, file, true)()
}

for (const name of spec.requires) {
  const require = nodeRequire('module').createRequire(`${proc.cwd()}/[require]`)
  require(name)
}
for (const name of spec.imports) await preload(name)

if (spec.source !== undefined) await runString(spec.source)
else if (spec.script !== undefined) await runFile(spec.script)
else await runString(await readStdin())
