// `@orivon/shim/vite`: the plugin a Vite site adds beside the aliases of dist/aliases.json, so that
// `AsyncLocalStorage`'s store and the ids of async_hooks follow an `await` in the site's code and its packages'. It
// rewrites each module after Vite's own steps (`enforce: 'post'`), in a build, in the dev server, in the dev server's
// pre-bundled dependencies and in Workers. A file it cannot read is named in a warning and left as written, and so is
// a function that carrying the store would change.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { carryMapped, packagedPrograms, startsPrograms } from './index.js'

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
      const done = carry(readFileSync(args.path, 'utf8'), args.path, (text) => warnings.push({ text }))
      return done === undefined ? { warnings } : { contents: done.code, loader: 'js' }
    })
  }
}

const rolldownOptimizer = {
  name: 'orivon-shim-context',
  transform (code, id) {
    const file = fileOf(id)
    if (!/\.[cm]?js$/.test(file)) return null
    const done = carry(code, file, (text) => this.warn(text))
    return done === undefined ? null : { code: done.code, map: mapOf(code, file, done) }
  }
}

const mapOf = (source, file, done) => ({ version: 3, sources: [file], sourcesContent: [source], names: [], mappings: done.mappings })

export function orivonShim () {
  const plugin = {
    name: 'orivon-shim-context',
    enforce: 'post',
    config () {
      const major = Number.parseInt(this?.meta?.viteVersion ?? '', 10)
      const optimizer = major >= 8 || this?.meta?.rolldownVersion !== undefined
        ? { rolldownOptions: { plugins: [rolldownOptimizer] } }
        : { esbuildOptions: { plugins: [esbuildOptimizer] } }
      return { optimizeDeps: optimizer, worker: { plugins: () => [plugin] } }
    },
    // The shell, utilities and font a WASIX program asks for where the site ships none: served in development, and laid
    // beside the build of a site that holds `child_process`.
    configureServer (server) {
      const files = new Map(packagedPrograms().map((file) => [`/${file.name}`, file.path]))
      server.middlewares.use((request, response, next) => {
        const path = files.get(fileOf(request.url ?? ''))
        if (path === undefined) return next()
        response.setHeader('Content-Type', path.endsWith('.gz') ? 'application/octet-stream' : 'text/plain; charset=utf-8')
        response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        response.end(readFileSync(path))
      })
    },
    generateBundle () {
      if (![...this.getModuleIds()].some((id) => startsPrograms(fileOf(id)))) return
      for (const file of packagedPrograms()) this.emitFile({ type: 'asset', fileName: file.name, source: readFileSync(file.path) })
    },
    transform (code, id) {
      const file = fileOf(id)
      if (id.startsWith('\0') || !SCRIPT.test(file)) return null
      const done = carry(code, file, (text) => this.warn(text))
      return done === undefined ? null : { code: done.code, map: mapOf(code, file, done) }
    }
  }
  return plugin
}

export default orivonShim
