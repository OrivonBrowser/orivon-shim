// `orivon-shim/vite`: the plugins of a Vite site, in a build, in the dev server and in Workers.
//
// - The names of dist/aliases.json reach this package.
// - A program that names a synchronous call past the page's own means, such as `spawnSync`, or a database, starts once
//   the page's helper or the engine is up: each script of a page is loaded through a module that waits
//   (`?orivon-hold`), and the helper's files are laid at the site's root. README.md says the same of the esbuild plugin.
// - The script of a child or a thread that a file names in a way a build can read is a bundle of its own under
//   `orivon-child/`, and `__dirname` and its like are the file's place below `/orivon/app`.
// - `AsyncLocalStorage`'s store and the ids of async_hooks follow an `await`: each module is rewritten after Vite's own
//   steps, the dev server's pre-bundled dependencies too. A file it cannot read is named in a warning and left as
//   written, and so is a function that carrying the store would change.

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix, relative, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { adaptSource, carryMapped, napiHalfFor, napiResolveFrom, napiRuntimeSource, liveEnvironment, packagedPrograms, pageScripts, shimAssets, siteHelpers, siteNeeds, startsPrograms } from './index.js'

const CARRIER = fileURLToPath(new URL('./carrier.generated.js', import.meta.url))
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte)$/

/** Vite's ids carry a query, and name a file of the disk or a virtual module. */
const fileOf = (id) => id.split('?', 1)[0]

function carry (code, file, warn) {
  if (file === CARRIER) return undefined
  try {
    return carryMapped(code, { carrier: CARRIER, left: (place) => { warn(`AsyncLocalStorage does not follow an await in a function of ${file}, left as it was written: ${place}`) } })
  } catch (error) {
    warn(`AsyncLocalStorage does not follow an await in ${file}, which could not be read: ${error.message}`)
    return undefined
  }
}

/** The dev server's pre-bundle runs none of Vite's plugins: each optimizer takes one of its own. */
const esbuildOptimizer = {
  name: 'orivon-shim-context',
  setup (build) {
    build.onLoad({ filter: /\.[cm]?js$/ }, (args) => {
      const warnings = []
      const source = readFileSync(args.path, 'utf8')
      const page = napiRuntimeSource(source, args.path)
      const done = carry(page ?? source, args.path, (text) => warnings.push({ text }))
      return done === undefined && page === undefined ? { warnings } : { contents: done?.code ?? page, loader: 'js' }
    })
  }
}

const rolldownOptimizer = {
  name: 'orivon-shim-context',
  transform (code, id) {
    const file = fileOf(id)
    if (!/\.[cm]?js$/.test(file)) return null
    const page = napiRuntimeSource(code, file)
    const done = carry(page ?? code, file, (text) => this.warn(text))
    if (done !== undefined) return { code: done.code, map: mapOf(page ?? code, file, done) }
    return page === undefined ? null : { code: page, map: null }
  }
}

const mapOf = (source, file, done) => ({ version: 3, sources: [file], sourcesContent: [source], names: [], mappings: done.mappings })

/** The aliases of dist/aliases.json, each matching its whole name. */
function aliasesOf (project) {
  let table = fileURLToPath(new URL('../../../dist/aliases.json', import.meta.url))
  if (!existsSync(table)) {
    try { table = createRequire(join(project, 'package.json')).resolve('orivon-shim/aliases') } catch { return [] }
  }
  return Object.entries(JSON.parse(readFileSync(table, 'utf8')).modules)
    .map(([name, replacement]) => ({ find: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`), replacement }))
}

/** The helper's file, the first `siteHelpers` lists. */
const HELPER = 'orivon-shim-sync-agent.js'
const PAGE_SCRIPT = /[?&]html-proxy\b(?!.*(?:inline-css|style-attr)).*[?&]index=(\d+)\.js/
const HOLD = 'orivon-hold'
const CHILD = 'orivon-child'
const marked = (id, mark) => new RegExp(`[?&]${mark}(?:&|$)`).test(id)
const withMark = (id, mark) => `${id}${id.includes('?') ? '&' : '?'}${mark}`
const withoutMark = (id, mark) => id.replace(new RegExp(`[?&]${mark}$`), '')
/** The address of a file the build was asked for. Vite 8 writes its path alone, and Vite 7 the whole of it. */
const emitted = (reference) => `new URL(import.meta.ROLLUP_FILE_URL_${reference}, import.meta.url).href`
const PARTS = ['start', 'sync', 'spare', 'sqlite', 'child'].map((part) => `orivon-shim/node/hold/${part}`)

/**
 * The parts that find what a program needs before its first line, and its children. `inWorker`: the plugin of a Worker's
 * own build, where nothing is held.
 */
function programPlugin (inWorker) {
  let config
  let dev = false
  /** The text of each script written in a page, by the page's file and the script's place in it, as Vite counts them. */
  const written = new Map()
  /** The program behind each hold of this build. */
  const held = new Set()
  /** Each child's bundle this build was asked for, which two files may start. */
  const children = new Map()

  const onServer = (context, options) => options?.ssr === true || context.environment?.config?.consumer === 'server'
  const given = (id) => {
    const index = PAGE_SCRIPT.exec(id)?.[1]
    return index === undefined ? undefined : written.get(`${fileOf(id)}#${index}`)
  }
  /** The source a dependency the dev server bundled ahead was made from. */
  const sourceOf = (context, file) => {
    const metadata = context.environment?.depsOptimizer?.metadata
    if (metadata === undefined) return file
    for (const info of [...Object.values(metadata.optimized), ...Object.values(metadata.discovered)]) if (info.file !== undefined && fileOf(info.file) === file) return info.src
    return file.includes('/.vite/') ? undefined : file
  }
  const needsOf = async (context, id) => await siteNeeds(id, async (specifier, from) => {
    const found = await context.resolve(specifier, from === id ? id : from, { skipSelf: true })
    if (found === null || found.external || found.id.startsWith('\0')) return undefined
    return sourceOf(context, fileOf(found.id))
  }, given)

  /** Where the dev server serves a file, against the site's root. */
  const served = (file) => {
    const inside = relative(config.root, file).split('\\').join('/')
    return `${config.base.replace(/\/$/, '')}${inside.startsWith('..') ? `/@fs/${file.replace(/^\//, '')}` : `/${inside}`}`
  }
  const helperAddress = (context) => {
    if (dev) return `new URL(${JSON.stringify(`${config.base}${HELPER}`)}, import.meta.url).href`
    let first
    for (const { name, path } of siteHelpers(config.root)) {
      const reference = context.emitFile({ type: 'asset', fileName: name, source: readFileSync(path) })
      if (name === HELPER) first = reference
    }
    return emitted(first)
  }

  /** The module in place of a program: what it needs, then the program itself. */
  async function holdSource (context, id) {
    const program = JSON.stringify(id)
    const needs = await needsOf(context, id)
    const asked = dev ? JSON.stringify(PAGE_SCRIPT.test(id) ? `${config.base.replace(/\/$/, '')}/${relative(config.root, id).split('\\').join('/')}` : served(id)) : program
    const exporting = !dev && !PAGE_SCRIPT.test(id) && /\bexport\b/.test(readFileSync(fileOf(id), 'utf8'))
    if (needs === undefined) return `import ${asked}\n${exporting ? `export * from ${asked}\n` : ''}`
    const { need, spare, database, looks } = needs
    const lines = [
      `import { begin, holdModule } from ${JSON.stringify(PARTS[0])}`,
      ...(need === 'none' ? [] : [`import ${JSON.stringify(PARTS[1])}`]),
      ...(spare ? [`import ${JSON.stringify(PARTS[2])}`] : []),
      ...(database ? [`import { engine } from ${JSON.stringify(PARTS[3])}`] : []),
      ...(looks ? ["globalThis[Symbol.for('orivon.shim.sync-looks')] = true"] : []),
      ...(need === 'none' ? [] : [`globalThis[Symbol.for('orivon.shim.sync-script')] = ${helperAddress(context)}`])
    ]
    if (!exporting) {
      held.add(id)
      return [...lines, `holdModule(() => import(${asked}), ${JSON.stringify(need)}, ${String(spare)}${database ? ', engine' : ''})`, ''].join('\n')
    }
    // A program that exports something is one another tool loads: its exports stay, and the module waits where it stands.
    return [
      `import ${JSON.stringify(withMark(id, `${HOLD}-first`))}`, `import ${asked}`, `export * from ${asked}`,
      ...(/\bexport\s+default\b|\bas\s+default\b/.test(readFileSync(fileOf(id), 'utf8')) ? [`export { default } from ${asked}`] : []), ''
    ].join('\n')
  }

  async function firstSource (context, id) {
    const { need, spare, database, looks } = await needsOf(context, id)
    return [
      `import { begin } from ${JSON.stringify(PARTS[0])}`,
      ...(need === 'none' ? [] : [`import ${JSON.stringify(PARTS[1])}`, `globalThis[Symbol.for('orivon.shim.sync-script')] = ${helperAddress(context)}`]),
      ...(spare ? [`import ${JSON.stringify(PARTS[2])}`] : []),
      ...(looks ? ["globalThis[Symbol.for('orivon.shim.sync-looks')] = true"] : []),
      ...(database ? [`import { engine } from ${JSON.stringify(PARTS[3])}`, 'await engine()'] : []),
      `const held = begin(${JSON.stringify(need)}, ${String(spare)})`, "if (typeof held !== 'function') await held", ''
    ].join('\n')
  }

  return {
    name: 'orivon-shim-program',
    enforce: 'pre',
    config (user) {
      const project = resolvePath(user.root ?? process.cwd())
      return {
        resolve: { alias: aliasesOf(project) },
        // A Worker's bundle is one classic script unless the site says otherwise, and the shim loads parts of itself with
        // `import()`: they go in that script. Vite 8 does so by itself.
        ...((user.worker?.format ?? 'iife') === 'iife' && !(Number.parseInt(this?.meta?.viteVersion ?? '', 10) >= 8) ? { worker: { rollupOptions: { output: { inlineDynamicImports: true } } } } : {}),
        ...(existsSync(join(project, 'node_modules', 'orivon-shim')) ? { optimizeDeps: { include: PARTS } } : {})
      }
    },
    configResolved (resolved) {
      config = resolved
      dev = resolved.command === 'serve'
    },
    buildStart () {
      held.clear()
      children.clear()
    },
    transformIndexHtml: {
      order: 'pre',
      handler (html, { filename }) {
        for (const [index, text] of pageScripts(html, !dev)) written.set(`${fileOf(filename)}#${String(index)}`, text)
      }
    },
    async resolveId (source, importer, options) {
      if (marked(source, HOLD) || marked(source, `${HOLD}-first`) || marked(source, CHILD)) {
        // The dev server is asked by an address below the site's root.
        if (!dev || existsSync(fileOf(source))) return source
        const mark = [HOLD, `${HOLD}-first`, CHILD].find((each) => marked(source, each))
        const found = await this.resolve(withoutMark(source, mark), importer, { ...options, skipSelf: true })
        return found === null ? null : withMark(found.id, mark)
      }
      if (dev || inWorker || config.build.lib || onServer(this, options)) return null
      const page = importer !== undefined && fileOf(importer).endsWith('.html')
      if (!(options.isEntry || page) || source.startsWith('\0')) return null
      if (!SCRIPT.test(fileOf(source)) && !PAGE_SCRIPT.test(source) && /\.\w+$/.test(fileOf(source))) return null
      const found = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (found === null || found.external || found.id.startsWith('\0') || !(SCRIPT.test(fileOf(found.id)) || PAGE_SCRIPT.test(found.id))) return found
      return await needsOf(this, found.id) === undefined ? found : withMark(found.id, HOLD)
    },
    async load (id) {
      if (marked(id, HOLD)) return await holdSource(this, withoutMark(id, HOLD))
      if (marked(id, `${HOLD}-first`)) return await firstSource(this, withoutMark(id, `${HOLD}-first`))
      if (!marked(id, CHILD)) return null
      const file = withoutMark(id, CHILD)
      return `import ${JSON.stringify(PARTS[4])}\nimport ${JSON.stringify(dev ? served(file) : file)}\n`
    },
    transform (code, id, options) {
      // A child's bundle is loaded in a Worker, which has no document for Vite to put a preload in.
      if (id.includes('vite/preload-helper')) return { code: code.replace(/\bdeps && deps\.length > 0/, "typeof document !== 'undefined' && deps && deps.length > 0"), map: null }
      const file = fileOf(id)
      if (id.startsWith('\0') || marked(id, HOLD) || marked(id, `${HOLD}-first`) || marked(id, CHILD) || !SCRIPT.test(file) || onServer(this, options)) return null
      const own = dev ? code : liveEnvironment(code)
      const done = adaptSource(own, file, config.root, ({ file: script, output }) => {
        if (dev) return `new URL(${JSON.stringify(withMark(served(script), CHILD))}, import.meta.url).href`
        // A Worker's build has no place for a child of its own beside the page's.
        if (inWorker) return undefined
        if (!children.has(output)) children.set(output, this.emitFile({ type: 'chunk', id: withMark(script, CHILD), fileName: output }))
        return emitted(children.get(output))
      })
      return done === undefined && own === code ? null : { code: done ?? own, map: null }
    }
  }
}

/** For the end of a page's pipeline: in development each program goes through its hold, and in a build its styles and scripts are asked for as the page loads. */
function pagePlugin () {
  let config
  return {
    name: 'orivon-shim-page',
    enforce: 'post',
    configResolved (resolved) { config = resolved },
    transformIndexHtml: {
      order: 'post',
      handler (html, { bundle, chunk, path, server }) {
        if (server !== undefined) {
          return html.replace(/(<script\b(?=[^>]*\btype=["']?module\b)[^>]*?\bsrc=)(["'])([^"']+)\2/gi, (tag, before, quote, src) =>
            /^(?:[a-z]+:|\/\/)/i.test(src) || src.includes('/@') || !(SCRIPT.test(fileOf(src)) || PAGE_SCRIPT.test(src)) ? tag : `${before}${quote}${withMark(src, HOLD)}${quote}`)
        }
        if (bundle === undefined || chunk === undefined || !chunk.moduleIds.some((id) => marked(id, HOLD))) return undefined
        const seen = new Set()
        const styles = new Set()
        const visit = (name) => {
          const one = bundle[name]
          if (seen.has(name) || one?.type !== 'chunk') return
          seen.add(name)
          one.imports.forEach(visit)
          for (const style of one.viteMetadata?.importedCss ?? []) styles.add(style)
        }
        // Of what the page's own chunk loads by `import()`, the programs it holds.
        const programs = new Set(chunk.moduleIds.filter((id) => marked(id, HOLD)).map((id) => withoutMark(id, HOLD)))
        for (const name of chunk.dynamicImports) if (bundle[name]?.type === 'chunk' && bundle[name].moduleIds.some((id) => programs.has(id))) visit(name)
        const base = config.base
        const address = (name) => /^(?:\/|[a-z]+:)/i.test(base) ? base + name : `${posix.relative(posix.dirname(path.replace(/^\//, '')), name)}`.replace(/^(?!\.)/, './')
        return [
          ...[...styles].filter((name) => !html.includes(name)).map((name) => ({ tag: 'link', attrs: { rel: 'stylesheet', crossorigin: true, href: address(name) }, injectTo: 'head' })),
          ...[...seen].filter((name) => !html.includes(name)).map((name) => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: address(name) }, injectTo: 'head' }))
        ]
      }
    }
  }
}

function contextPlugin () {
  let root = process.cwd()
  return {
    name: 'orivon-shim-context',
    enforce: 'post',
    config () {
      const major = Number.parseInt(this?.meta?.viteVersion ?? '', 10)
      const optimizer = major >= 8 || this?.meta?.rolldownVersion !== undefined
        ? { rolldownOptions: { plugins: [rolldownOptimizer] } }
        : { esbuildOptions: { plugins: [esbuildOptimizer] } }
      return { optimizeDeps: optimizer, worker: { plugins: () => [programPlugin(true), contextPlugin()] } }
    },
    // The shell, utilities and font a WASIX program asks for where the site ships none: served in development, and laid
    // beside the build of a site that holds `child_process`.
    configResolved (config) { root = config.root },
    // A package's WebAssembly half takes emnapi from where the runtime that instantiates it does (napi-runtime.ts).
    async resolveId (source, importer, options) {
      if (importer === undefined) return null
      const page = !(options?.ssr === true || this.environment?.config?.consumer === 'server')
      const from = napiResolveFrom(source, fileOf(importer))
      if (from !== undefined) return await this.resolve(source, join(from, 'package.json'), { ...options, skipSelf: true })
      const half = page ? napiHalfFor(source, dirname(fileOf(importer))) : undefined
      return half === undefined ? null : await this.resolve(half.name, join(half.from, 'package.json'), { ...options, skipSelf: true })
    },
    configureServer (server) {
      const files = new Map([...packagedPrograms(), ...siteHelpers(server.config.root)].flatMap((file) => [`/${file.name}`, `${server.config.base}${file.name}`].map((name) => [name, file.path])))
      server.middlewares.use((request, response, next) => {
        const asked = fileOf(request.url ?? '')
        // The engine asks for its wasm beside its module, which the pre-bundle has put in a folder of its own.
        const path = files.get(asked) ?? (/\/deps\/sqlite3\.wasm$/.test(asked) ? shimAssets().find((asset) => asset.name === 'sqlite3.wasm')?.path : undefined)
        if (path === undefined) return next()
        response.setHeader('Content-Type', path.endsWith('.gz') ? 'application/octet-stream' : path.endsWith('.js') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'text/plain; charset=utf-8')
        response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        response.end(readFileSync(path))
      })
    },
    generateBundle (_options, bundle) {
      if (![...this.getModuleIds()].some((id) => startsPrograms(fileOf(id)))) return
      for (const file of [...packagedPrograms(), ...siteHelpers(root)]) if (bundle[file.name] === undefined) this.emitFile({ type: 'asset', fileName: file.name, source: readFileSync(file.path) })
    },
    transform (code, id, options) {
      const file = fileOf(id)
      if (id.startsWith('\0') || !SCRIPT.test(file)) return null
      const server = options?.ssr === true || this.environment?.config?.consumer === 'server'
      const page = server ? undefined : napiRuntimeSource(code, file)
      const done = carry(page ?? code, file, (text) => this.warn(text))
      if (done !== undefined) return { code: done.code, map: mapOf(page ?? code, file, done) }
      return page === undefined ? null : { code: page, map: null }
    }
  }
}

export function orivonShim () {
  return [programPlugin(false), contextPlugin(), pagePlugin()]
}

export default orivonShim
