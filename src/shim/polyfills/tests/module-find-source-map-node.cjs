// Runs module-find-source-map.test.ts's side of Node: sets the source maps flag as the mode says, requires every file of a
// folder, asks every query and prints what `findSourceMap` answered as JSON. `process.argv[2]` is the folder, the mode, the
// files and the queries, as JSON data.

const m = require('node:module')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const { dir, mode, files, queries } = JSON.parse(process.argv[2])
const flag = (on, options) => m.setSourceMapsSupport(on, options)
const threw = {}
const found = {}
if (mode === 'on' || mode === 'off after') flag(true)
if (mode === 'nodeModules') flag(true, { nodeModules: true })
for (const file of files) {
  try { require(path.join(dir, file)); threw[file] = false } catch { threw[file] = true }
}
if (mode === 'late') flag(true)
if (mode === 'off after') flag(false)
for (const query of queries) {
  const asked = query.replace('{base}', dir).replace('{url}', pathToFileURL(dir).href)
  const map = m.findSourceMap(asked)
  found[query] = map === undefined ? null : { payload: map.payload, lineLengths: map.lineLengths, instance: map instanceof m.SourceMap }
}
console.log(JSON.stringify({ threw, found }))
