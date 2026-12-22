// Writes scripts/data/electron-members.json: the names Electron has on each object of the `electron` module, read from
// the electron.d.ts of the `electron` package. The shim refuses by name a member of this list that it does not build,
// and answers `undefined` to every other name, so the list is what a program may expect to be there.
//
//   node scripts/electron-members.mjs <path to electron.d.ts>    rewrites the file
//
// `electron` is not a dependency of this repository, so the file stands for electron.d.ts in every run, and a test
// holds it to a real one where ORIVON_ELECTRON_DTS names one. A module of Electron is a `const` of an interface or of a
// class's statics; `session.instance`, `session.cookies` and `session.webRequest` are the members of the objects a
// session hands out. electron.d.ts declares one member per line, indented four spaces, which this reads.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isInvokedDirectly } from './cli.mjs'

export const MEMBERS_PATH = 'scripts/data/electron-members.json'

/** The objects of the module by the declaration that holds their members: `static` for a class's own statics. */
const OBJECTS = {
  app: ['App'],
  autoUpdater: ['AutoUpdater'],
  clipboard: ['Clipboard'],
  crashReporter: ['CrashReporter'],
  desktopCapturer: ['DesktopCapturer'],
  dialog: ['Dialog'],
  globalShortcut: ['GlobalShortcut'],
  nativeImage: ['NativeImage', 'static'],
  net: ['Net'],
  powerMonitor: ['PowerMonitor'],
  protocol: ['Protocol'],
  safeStorage: ['SafeStorage'],
  screen: ['Screen'],
  session: ['Session', 'static'],
  'session.instance': ['Session', 'instance'],
  'session.cookies': ['Cookies', 'instance'],
  'session.webRequest': ['WebRequest', 'instance'],
  shell: ['Shell'],
  utilityProcess: ['UtilityProcess', 'static'],
  webContents: ['WebContents', 'static'],
  webFrame: ['WebFrame']
}

/** The names declared directly inside the interface or class `name` of the `Electron` namespace. */
function membersOf (lines, name, which) {
  const start = lines.findIndex((line) => new RegExp(`^ {2}(?:interface|class) ${name}(?:<[^>]*>)?(?: (?:extends|implements) [^{]*)? \\{`).test(line))
  if (start === -1) throw new Error(`electron.d.ts: no interface or class ${name}`)
  const found = new Set()
  for (let at = start + 1; lines[at] !== '  }'; at++) {
    if (lines[at] === undefined) throw new Error(`electron.d.ts: ${name} does not end`)
    const member = /^ {4}(static )?(?:readonly )?([A-Za-z_$][\w$]*)\??[(<:]/.exec(lines[at])
    if (member === null || member[2] === 'constructor') continue
    if (which === undefined || (member[1] !== undefined) === (which === 'static')) found.add(member[2])
  }
  return [...found].sort()
}

/** `electron-members.json` for the text of an electron.d.ts. */
export function renderMembers (text) {
  const lines = text.split('\n')
  const version = /^\/\/ Type definitions for Electron (\S+)$/m.exec(text)?.[1]
  if (version === undefined) throw new Error('electron.d.ts: no "// Type definitions for Electron <version>" line names the version')
  const rows = Object.entries(OBJECTS).map(([object, [name, which]]) => `    ${JSON.stringify(object)}: ${JSON.stringify(membersOf(lines, name, which))}`)
  return ['{', `  "electronVersion": ${JSON.stringify(version)},`, '  "objects": {', rows.join(',\n'), '  }', '}', ''].join('\n')
}

if (isInvokedDirectly(import.meta.url)) {
  const [dtsPath] = process.argv.slice(2)
  if (dtsPath === undefined) {
    console.error('usage: node scripts/electron-members.mjs <path to electron.d.ts>')
    process.exit(2)
  }
  writeFileSync(fileURLToPath(new URL(`../${MEMBERS_PATH}`, import.meta.url)), renderMembers(readFileSync(dtsPath, 'utf8')))
}
