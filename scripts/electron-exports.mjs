// Writes the list of the `electron` module's exports, and the module of named exports made from it, out of the
// electron.d.ts of the `electron` package:
//
//   node scripts/electron-exports.mjs <path to electron.d.ts>     rewrites both files
//   node scripts/electron-exports.mjs --check [<electron.d.ts>]   fails when exports.ts does not follow from the JSON
//                                                                 or, given a d.ts, the JSON does not follow from it
//
// electron.d.ts declares the module's exports in five namespaces of `Electron`. `Main`, `Renderer` and `Utility` hold
// what `require('electron')` has in each of those processes, `Common` what main and renderer both have, and
// `CrossProcessExports`, which `declare module 'electron'` exports, all of them. Each line inside one is a one-line
// declaration: a `const` is an object the module holds (`app`, `net`), a `class` a class (`BrowserWindow`), a
// `function` a function; `type` and `interface` lines are types and hold nothing at run time. A line of any other
// shape, or an export the namespaces disagree on, stops the script, so a change in the file's layout is read by a
// person rather than guessed past. `typescript@7` is the Go port and offers no parser to JavaScript, so this reads
// lines.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isInvokedDirectly } from './cli.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

export const JSON_PATH = 'src/shim-electron/generated/electron-exports.json'
export const MODULE_PATH = 'src/shim-electron/generated/exports.ts'

/** Each namespace that lists exports for some processes, and which processes. */
const PROCESS_NAMESPACES = { Main: ['main'], Renderer: ['renderer'], Utility: ['utility'], Common: ['main', 'renderer'] }
/** The namespace `declare module 'electron'` exports: every name of the others. */
const ALL = 'CrossProcessExports'
const PROCESS_ORDER = ['main', 'renderer', 'utility']
const VALUE_KINDS = { const: 'module', class: 'class', function: 'function' }
const TYPE_KINDS = new Set(['type', 'interface'])
/** Named exports the runtime's module has beyond Electron's own: `remote`, which Electron removed in version 14 and an older app still reads. */
const RUNTIME_EXPORTS = ['remote']

/**
 * The exports of `declare module 'electron'`, in the order `CrossProcessExports` lists them, each with the processes
 * whose `electron` has it and whether it is a module object, a class or a function. Throws, naming the line, at
 * anything it cannot read as that.
 */
export function parseElectronExports (text) {
  const version = /^\/\/ Type definitions for Electron (\S+)$/m.exec(text)?.[1]
  if (version === undefined) throw new Error('electron.d.ts: no "// Type definitions for Electron <version>" line names the version')
  /** @type {Map<string, Map<string, string>>} */
  const namespaces = new Map()
  /** @type {Map<string, string> | undefined} */
  let current
  for (const [index, line] of text.split('\n').entries()) {
    const where = `electron.d.ts:${index + 1}`
    const opened = /^ {2}namespace (\w+) \{$/.exec(line)
    if (opened !== null) {
      const name = opened[1]
      if (name !== ALL && !Object.hasOwn(PROCESS_NAMESPACES, name)) throw new Error(`${where}: namespace ${name} is not one this script knows; read the file and teach the script what it holds`)
      current = new Map()
      namespaces.set(name, current)
      continue
    }
    if (current === undefined) continue
    if (line === '  }') { current = undefined; continue }
    const declared = /^ {4}(\w+) ([A-Za-z_$][\w$]*)\b.*;?$/.exec(line)
    const keyword = declared?.[1]
    if (declared === null || keyword === undefined || !(TYPE_KINDS.has(keyword) || Object.hasOwn(VALUE_KINDS, keyword)) || !isOneLine(line)) {
      throw new Error(`${where}: not a one-line declaration this script reads: ${line.trim()}`)
    }
    if (TYPE_KINDS.has(keyword)) continue
    current.set(declared[2], VALUE_KINDS[keyword])
  }

  for (const name of [...Object.keys(PROCESS_NAMESPACES), ALL]) {
    if (!namespaces.has(name)) throw new Error(`electron.d.ts: no namespace ${name}`)
  }
  const all = /** @type {Map<string, string>} */ (namespaces.get(ALL))
  const exports = []
  for (const [name, type] of all) {
    const processes = new Set()
    for (const [namespace, which] of Object.entries(PROCESS_NAMESPACES)) {
      const there = namespaces.get(namespace)?.get(name)
      if (there === undefined) continue
      if (there !== type) throw new Error(`electron.d.ts: ${name} is a ${there} in ${namespace} and a ${type} in ${ALL}`)
      for (const process of which) processes.add(process)
    }
    if (processes.size === 0) throw new Error(`electron.d.ts: ${ALL} exports ${name}, which no process's namespace has`)
    exports.push({ name, process: PROCESS_ORDER.filter((process) => processes.has(process)), type })
  }
  for (const namespace of Object.keys(PROCESS_NAMESPACES)) {
    for (const name of namespaces.get(namespace)?.keys() ?? []) {
      if (!all.has(name)) throw new Error(`electron.d.ts: ${namespace} has ${name}, which ${ALL} does not export`)
    }
  }
  return { electronVersion: version, exports }
}

/** A declaration that ends on its own line: a `;`, or an empty class body. */
function isOneLine (line) {
  return line.endsWith(';') || line.endsWith('{}')
}

/** electron-exports.json: one export per line, so a new Electron's change reads as a diff of names. */
export function renderJson (data) {
  const rows = data.exports.map((entry) => `    { "name": ${JSON.stringify(entry.name)}, "process": [${entry.process.map((p) => JSON.stringify(p)).join(', ')}], "type": ${JSON.stringify(entry.type)} }`)
  return [
    '{',
    `  "electronVersion": ${JSON.stringify(data.electronVersion)},`,
    '  "source": "electron.d.ts of the electron package, read by scripts/electron-exports.mjs",',
    '  "exports": [',
    rows.join(',\n'),
    '  ]',
    '}',
    ''
  ].join('\n')
}

/** generated/exports.ts: one named export per name, read off the realm's one `electron` module, which is the default export. */
export function renderExportsModule (data) {
  const names = [...data.exports.map((entry) => entry.name), ...RUNTIME_EXPORTS]
  return [
    `// Generated by scripts/electron-exports.mjs from electron-exports.json, the exports of Electron ${data.electronVersion}. Do not`,
    '// edit: rewrite both files with `node scripts/electron-exports.mjs <path to electron.d.ts>`.',
    '//',
    "// One named export per export of the `electron` module, and `remote`, so a named import of any of them bundles. Each",
    "// is the member of the realm's one `electron` module (`realmElectron` in runtime.ts), which is the default export;",
    '// the runtime is started before this module is evaluated.',
    '',
    "import { realmElectron } from '../runtime.js'",
    '',
    'const electron = realmElectron()',
    '',
    ...names.map((name) => `export const ${name} = electron.${name}`),
    '',
    'export default electron',
    ''
  ].join('\n')
}

if (isInvokedDirectly(import.meta.url)) {
  const args = process.argv.slice(2)
  const check = args[0] === '--check'
  const dtsPath = check ? args[1] : args[0]
  if (!check && dtsPath === undefined) {
    console.error('usage: node scripts/electron-exports.mjs <path to electron.d.ts> | --check [<path to electron.d.ts>]')
    process.exit(2)
  }
  const fromDts = dtsPath === undefined ? undefined : parseElectronExports(readFileSync(dtsPath, 'utf8'))
  if (check) {
    const stale = []
    const json = readFileSync(`${ROOT}${JSON_PATH}`, 'utf8')
    if (fromDts !== undefined && json !== renderJson(fromDts)) stale.push(`${JSON_PATH} does not follow from ${dtsPath}`)
    if (readFileSync(`${ROOT}${MODULE_PATH}`, 'utf8') !== renderExportsModule(JSON.parse(json))) stale.push(`${MODULE_PATH} does not follow from ${JSON_PATH}`)
    if (stale.length > 0) {
      for (const line of stale) console.error(line)
      console.error('Rewrite both with: node scripts/electron-exports.mjs <path to electron.d.ts>')
      process.exit(1)
    }
    console.log(`exports.ts follows from electron-exports.json${fromDts === undefined ? '' : `, which follows from ${dtsPath}`}.`)
  } else if (fromDts !== undefined) {
    writeFileSync(`${ROOT}${JSON_PATH}`, renderJson(fromDts))
    writeFileSync(`${ROOT}${MODULE_PATH}`, renderExportsModule(fromDts))
    console.log(`Wrote ${JSON_PATH} and ${MODULE_PATH}: ${fromDts.exports.length} exports of Electron ${fromDts.electronVersion}.`)
  }
}
