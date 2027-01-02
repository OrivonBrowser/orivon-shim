// `orivon-shim/webpack`: the loader a webpack site adds beside the aliases of dist/aliases.json, as
// `{ test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: 'orivon-shim/webpack' }`. It reads what the other loaders answered.
//
// - An entry that names a synchronous call past the page's own means, such as `spawnSync`, or a database, starts once
//   the page's helper or the engine is up, and the helper's files are laid in the output.
// - The script of a child or a thread that a file names in a way a build can read is a bundle of its own under
//   `orivon-child/`, and `__dirname` and its like are the file's place below `/orivon/app`.
// - `AsyncLocalStorage`'s store and the ids of async_hooks follow an `await`. A file it cannot read is named in a warning
//   and runs as written, and so is a function that carrying the store would change.

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { adaptSource, carryMapped, napiRuntimeSource, packagedPrograms, siteHelpers, siteNeeds, startsPrograms } from './index.js'

const CARRIER = fileURLToPath(new URL('./carrier.generated.js', import.meta.url))
const SELF = fileURLToPath(import.meta.url)
/** What the modules written here stand on: a CommonJS file, so that each runs its lines in order. */
const ORDERED = fileURLToPath(new URL('./empty.cjs', import.meta.url))
const HELD = 'orivon-held'
const PAGE = '(globalThis.document?.baseURI??globalThis.location?.origin)'

const request = (kind, options, file) => `!!${SELF}?${new URLSearchParams({ kind, ...options }).toString().replaceAll('!', '%21')}!${file}`

/** Lays a file as it is: a minimizer reads a script as a classic one, and these are finished. */
const lay = (context, { name, path }) => { context.emitFile(name, readFileSync(path), undefined, { minimized: true }) }

/** A part of the hold, from the package the site installed. */
function part (root, name) {
  let dist = fileURLToPath(new URL('../../../dist', import.meta.url))
  if (!existsSync(join(dist, 'aliases.json'))) dist = dirname(createRequire(join(root, 'package.json')).resolve('orivon-shim/aliases'))
  return JSON.stringify(join(dist, 'node', 'hold', `${name}.js`))
}

/** The modules this loader writes itself, each asked for by a request that names `kind`. */
const WRITTEN = {
  /** Before an entry: what it needs, then the entry. */
  hold (context, { file, need, spare, database, looks }) {
    const root = context.rootContext
    if (need !== 'none') for (const each of siteHelpers(root)) lay(context, each)
    return [
      `const { hold } = require(${part(root, 'start')})`,
      ...(looks === 'true' ? ["globalThis[Symbol.for('orivon.shim.sync-looks')] = true"] : []),
      ...(need === 'none' ? [] : [`globalThis[Symbol.for('orivon.shim.sync-script')] = new URL(__webpack_public_path__, ${PAGE}).href`, `require(${part(root, 'sync')})`]),
      ...(spare === 'true' ? [`require(${part(root, 'spare')})`] : []),
      `module.exports = hold(() => require(${JSON.stringify(file)}), ${JSON.stringify(need)}, ${spare}${database === 'true' ? `, () => require(${part(root, 'sqlite')}).engine()` : ''})`
    ].join('\n')
  },
  /** The first module of a child: its files are beside the address it was started from, not beside its Worker's. */
  child (context, { file, output, served }) {
    const publicPath = context._compiler?.options.output.publicPath
    const up = posix.relative(posix.dirname(output), '.') || '.'
    return [
      ...(publicPath === undefined || publicPath === 'auto' ? [`const at = globalThis[Symbol.for('orivon.shim.served')]?.get(${JSON.stringify(served)})`, `if (at !== undefined) __webpack_public_path__ = new URL(${JSON.stringify(`${up}/`)}, at).href`] : []),
      `require(${part(context.rootContext, 'child')})`,
      `require(${JSON.stringify(file)})`
    ].join('\n')
  }
}

/** The children each compilation has been asked for, by where they go. */
const asked = new WeakMap()
/** The compilers that build them, each told once. */
const told = new WeakSet()

/**
 * Has the site's build make `script` a bundle of its own. A child runs in a module Worker, which loads no chunk of
 * webpack's, so it is one file: a compiler of its own makes it, once the site's modules are read, since a child may start
 * itself, or the page's program.
 */
function bundle (context, script) {
  let compilation = context._compilation
  while (compilation.compiler.parentCompilation !== undefined) compilation = compilation.compiler.parentCompilation
  if (!asked.has(compilation)) asked.set(compilation, new Map())
  if (!asked.get(compilation).has(script.output)) asked.get(compilation).set(script.output, script)
  const { compiler } = compilation
  if (told.has(compiler)) return
  told.add(compiler)
  compiler.hooks.finishMake.tapPromise('orivon-shim', async (site) => {
    // A child's own files may ask for more, which this reaches too.
    for (const [output, { file, served }] of asked.get(site) ?? []) await built(site, output, request('child', { file, output, served: served[0] }, ORDERED))
  })
}

function built (site, output, entry) {
  const { EntryPlugin, optimize, webworker } = site.compiler.webpack
  const child = site.createChildCompiler(`orivon-shim ${output}`, { filename: output }, [
    new webworker.WebWorkerTemplatePlugin(), new EntryPlugin(site.compiler.context, entry, { name: output }), new optimize.LimitChunkCountPlugin({ maxChunks: 1 })
  ])
  const { module } = child.options
  child.options = { ...child.options, module: { ...module, parser: { ...module.parser, javascript: { ...module.parser?.javascript, dynamicImportMode: 'eager' } } } }
  return new Promise((resolve, reject) => {
    child.runAsChild((error, _entries, compilation) => {
      if (error) reject(error)
      else { if (compilation.errors.length > 0) site.errors.push(...compilation.errors); resolve() }
    })
  })
}

/** What is asked of webpack for each file of the site in a bundle of a page. */
async function forPage (context, source) {
  const file = context.resourcePath
  const root = context.rootContext
  // An ES module has no `require`, and a CommonJS file no `import`.
  const esm = context._module?.type === 'javascript/esm' || /^\s*(?:import(?!\s*\()|export)\b/m.test(source)
  if (!context.resourceQuery.includes(HELD) && isEntry(context)) {
    // What the entry names lies in other files, which this module's cache entry does not follow.
    context.cacheable(false)
    const resolve = context.getResolve()
    const needs = await siteNeeds(file, async (specifier, from) => {
      try { return (await resolve(dirname(from), specifier) || undefined)?.split('?', 1)[0] } catch { return undefined }
    })
    if (needs !== undefined) {
      const options = Object.fromEntries(Object.entries(needs).map(([name, value]) => [name, String(value)]))
      const held = JSON.stringify(request('hold', { ...options, file: `${file}${context.resourceQuery === '' ? '?' : `${context.resourceQuery}&`}${HELD}` }, ORDERED))
      return { whole: esm ? `import ${held}\n` : `module.exports = require(${held})\n` }
    }
  }
  const adapted = adaptSource(source, file, root, (script) => {
    // The child is asked for as this runs, not when an earlier answer is taken again.
    context.cacheable(false)
    bundle(context, script)
    return `new URL(__webpack_public_path__+${JSON.stringify(script.output)},${PAGE}).href`
  })
  return adapted === undefined ? undefined : { source: adapted }
}

/** True for a module the site's own build starts from. */
function isEntry (context) {
  const graph = context._compilation?.moduleGraph
  if (graph === undefined || context._compiler?.isChild() === true) return false
  return [...graph.getIncomingConnections(context._module)].some(({ dependency }) => dependency?.type === 'entry')
}

export default function orivonShimLoader (source, inputMap) {
  const written = this.getOptions?.()
  if (written?.kind !== undefined) return WRITTEN[written.kind](this, written)
  // Run apart from the compilation, as thread-loader runs one, there is no graph to ask and no bundle to add.
  if (this._compilation === undefined) return carried(this, source, inputMap, (...answer) => { this.callback(...answer) })
  const done = this.async()
  const forNode = this._compiler?.options.externalsPresets?.node === true
  Promise.resolve(forNode ? undefined : forPage(this, source)).then((adapted) => {
    if (adapted?.whole !== undefined) done(null, adapted.whole)
    else {
      const given = adapted?.source ?? source
      carried(this, forNode ? given : napiRuntimeSource(given, this.resourcePath) ?? given, inputMap, done)
    }
  }).catch(done)
}

function carried (context, source, inputMap, done) {
  const file = context.resourcePath
  // A site that holds `child_process` gets the programs a WASIX one may ask for beside its output.
  if (startsPrograms(file)) for (const each of [...packagedPrograms(), ...siteHelpers(context.rootContext)]) lay(context, each)
  const map = typeof inputMap === 'string' ? JSON.parse(inputMap) : inputMap
  let made
  try {
    const left = (place) => { context.emitWarning(new Error(`AsyncLocalStorage does not follow an await in a function of ${file}, left as it was written: ${place}`)) }
    made = file === CARRIER ? undefined : carryMapped(source, { carrier: CARRIER, scripts: 'require', mappings: map?.mappings, left })
  } catch (error) {
    context.emitWarning(new Error(`AsyncLocalStorage does not follow an await in ${file}, which could not be read: ${error.message}`))
  }
  if (made === undefined) return done(null, source, inputMap)
  const newMap = map === undefined || map === null
    ? { version: 3, sources: [file], sourcesContent: [source], names: [], mappings: made.mappings }
    : { ...map, mappings: made.mappings }
  done(null, made.code, context.sourceMap ? newMap : undefined)
}
