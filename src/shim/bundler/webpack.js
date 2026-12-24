// `@orivon/shim/webpack`: the loader a webpack site adds beside the aliases of dist/aliases.json, as
// `{ test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: '@orivon/shim/webpack' }`, so that `AsyncLocalStorage`'s store and
// the ids of async_hooks follow an `await`. It reads what the other loaders answered, and names in a warning a file it
// cannot read, which runs as written, and a function that carrying the store would change.

import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { carryMapped, packagedPrograms, startsPrograms } from './index.js'

const CARRIER = fileURLToPath(new URL('./carrier.generated.js', import.meta.url))

export default function orivonShimLoader (source, inputMap) {
  const file = this.resourcePath
  // A site that holds `child_process` gets the programs a WASIX one may ask for beside its output.
  if (startsPrograms(file)) for (const each of packagedPrograms()) this.emitFile(each.name, readFileSync(each.path))
  const map = typeof inputMap === 'string' ? JSON.parse(inputMap) : inputMap
  let done
  try {
    const left = (place) => { this.emitWarning(new Error(`AsyncLocalStorage does not follow an await in a function of ${file}, left as it was written: ${place}`)) }
    done = file === CARRIER ? undefined : carryMapped(source, { carrier: CARRIER, scripts: 'require', mappings: map?.mappings, left })
  } catch (error) {
    this.emitWarning(new Error(`AsyncLocalStorage does not follow an await in ${file}, which could not be read: ${error.message}`))
  }
  if (done === undefined) return this.callback(null, source, inputMap)
  const made = map === undefined || map === null
    ? { version: 3, sources: [file], sourcesContent: [source], names: [], mappings: done.mappings }
    : { ...map, mappings: done.mappings }
  this.callback(null, done.code, this.sourceMap ? made : undefined)
}
