// The writer of the Electron export list: what it reads out of an electron.d.ts, what it refuses to guess past, and
// that the committed files are what it writes. The committed JSON is held to a real electron.d.ts only when
// ORIVON_ELECTRON_DTS names one, since `electron` is not a dependency of this repository.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { JSON_PATH, MODULE_PATH, parseElectronExports, renderExportsModule, renderJson } from '../electron-exports.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../electron-exports.mjs', import.meta.url))

/** The shape of electron.d.ts, cut down: a class and a constant outside the namespaces, then the five namespaces. */
const DTS = `// Type definitions for Electron 44.9.3
// Project: http://electronjs.org/

declare namespace Electron {
  const NodeEventEmitter: typeof import('events').EventEmitter;
  class BrowserWindow extends NodeEventEmitter {
    constructor(options?: object);
  }
  namespace Common {
    type Event<Params extends object = {}> = Electron.Event<Params>;
    const shell: Shell;
    type Shell = Electron.Shell;
  }
  namespace Main {
    const app: App;
    type App = Electron.App;
    class BrowserWindow extends Electron.BrowserWindow {}
    const net: Net;
  }
  namespace Renderer {
    const ipcRenderer: IpcRenderer;
    function standalone(): void;
  }
  namespace Utility {
    const net: Net;
    const parentPort: ParentPort;
  }
  namespace CrossProcessExports {
    const app: App;
    class BrowserWindow extends Electron.BrowserWindow {}
    const ipcRenderer: IpcRenderer;
    const net: Net;
    const parentPort: ParentPort;
    const shell: Shell;
    function standalone(): void;
  }
  const app: App;
}

declare module 'electron' {
  export = Electron.CrossProcessExports;
}
`

const committedJson = (): string => readFileSync(`${ROOT}${JSON_PATH}`, 'utf8')

describe('parseElectronExports', () => {
  it('reads each export of CrossProcessExports with the processes that have it and its kind', () => {
    expect(parseElectronExports(DTS)).toEqual({
      electronVersion: '44.9.3',
      exports: [
        { name: 'app', process: ['main'], type: 'module' },
        { name: 'BrowserWindow', process: ['main'], type: 'class' },
        { name: 'ipcRenderer', process: ['renderer'], type: 'module' },
        { name: 'net', process: ['main', 'utility'], type: 'module' },
        { name: 'parentPort', process: ['utility'], type: 'module' },
        { name: 'shell', process: ['main', 'renderer'], type: 'module' },
        { name: 'standalone', process: ['renderer'], type: 'function' }
      ]
    })
  })

  it('refuses a file with no version line', () => {
    expect(() => parseElectronExports(DTS.replace(/^\/\/ Type definitions.*\n/, ''))).toThrow(/version/)
  })

  it('refuses a line inside a namespace that is not a one-line declaration it knows', () => {
    expect(() => parseElectronExports(DTS.replace('    const parentPort: ParentPort;\n  }', '    enum Mode { A }\n  }'))).toThrow(/electron\.d\.ts:\d+: .*enum Mode/)
    expect(() => parseElectronExports(DTS.replace('    const shell: Shell;\n', '    const shell: {\n      open(): void;\n    };\n'))).toThrow(/electron\.d\.ts:\d+/)
  })

  it('refuses a namespace it does not know, and a missing one', () => {
    expect(() => parseElectronExports(DTS.replace('namespace Utility', 'namespace Worker'))).toThrow(/Worker/)
    expect(() => parseElectronExports(DTS.replace(/ {2}namespace Utility \{[\s\S]*?\n {2}\}\n/, ''))).toThrow(/Utility/)
  })

  it('refuses exports the process namespaces and CrossProcessExports disagree on', () => {
    expect(() => parseElectronExports(DTS.replace('    const shell: Shell;\n    function', '    const shell: Shell;\n    const extra: Extra;\n    function'))).toThrow(/extra/)
    expect(() => parseElectronExports(DTS.replace('    const ipcRenderer: IpcRenderer;\n    function', '    const ipcRenderer: IpcRenderer;\n    const webUtils: WebUtils;\n    function'))).toThrow(/webUtils/)
    expect(() => parseElectronExports(DTS.replace('  namespace Main {\n    const app: App;', '  namespace Main {\n    class app {}'))).toThrow(/app/)
  })
})

describe('the rendered files', () => {
  it('the JSON has one export per line and parses back to the data', () => {
    const data = parseElectronExports(DTS)
    const text = renderJson(data)
    expect(JSON.parse(text)).toEqual({ ...data, source: expect.any(String) })
    expect(text).toContain('\n    { "name": "net", "process": ["main", "utility"], "type": "module" },\n')
    expect(text.endsWith('}\n')).toBe(true)
  })

  it('the module has one named export per name, remote, and the module as its default', () => {
    const text = renderExportsModule(parseElectronExports(DTS))
    expect(text).toContain('Electron 44.9.3')
    expect(text).toContain("import { realmElectron } from '../runtime.js'")
    const named = [...text.matchAll(/^export const (\w+) = electron\.(\w+)$/gm)].map((m) => [m[1], m[2]])
    expect(named).toEqual(['app', 'BrowserWindow', 'ipcRenderer', 'net', 'parentPort', 'shell', 'standalone', 'remote'].map((n) => [n, n]))
    expect(text).toMatch(/^export default electron$/m)
  })
})

describe('the committed files', () => {
  it('exports.ts is what the script writes from the committed JSON', () => {
    const data = JSON.parse(committedJson())
    expect(readFileSync(`${ROOT}${MODULE_PATH}`, 'utf8'), 'stale: rerun node scripts/electron-exports.mjs <electron.d.ts>').toBe(renderExportsModule(data))
    expect(committedJson()).toBe(renderJson(data))
  })

  it('the JSON names the Electron version support.json states, by its major', () => {
    const { electronVersion } = JSON.parse(committedJson()) as { electronVersion: string }
    const support = JSON.parse(readFileSync(`${ROOT}src/shim/support.json`, 'utf8')) as { electron: string }
    expect(electronVersion.split('.')[0]).toBe(support.electron)
  })

  it('names every export once, each with a process and a kind', () => {
    const { exports } = JSON.parse(committedJson()) as { exports: Array<{ name: string, process: string[], type: string }> }
    expect(new Set(exports.map((e) => e.name)).size).toBe(exports.length)
    for (const entry of exports) {
      expect(entry.name).toMatch(/^[A-Za-z_$][\w$]*$/)
      expect(entry.process.length).toBeGreaterThan(0)
      expect(entry.process.every((p) => ['main', 'renderer', 'utility'].includes(p))).toBe(true)
      expect(['module', 'class', 'function']).toContain(entry.type)
    }
    expect(exports.map((e) => e.name)).toEqual(expect.arrayContaining(['app', 'net', 'WebContentsView', 'ipcRenderer', 'parentPort', 'utilityProcess']))
  })

  it.skipIf(process.env.ORIVON_ELECTRON_DTS === undefined)('the JSON is what the script reads from ORIVON_ELECTRON_DTS', () => {
    const dts = readFileSync(process.env.ORIVON_ELECTRON_DTS as string, 'utf8')
    expect(committedJson()).toBe(renderJson(parseElectronExports(dts)))
  })

  it('--check passes on the committed tree', () => {
    expect(execFileSync(process.execPath, [SCRIPT, '--check'], { cwd: ROOT, encoding: 'utf8' })).toMatch(/exports\.ts follows from electron-exports\.json/)
  })
})
