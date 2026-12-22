// process.report: the settings Node has and validates, getReport()'s document and writeReport()'s file. The keys of the
// document are Node 24.11.1's (a list measured there, also compared with the Node running these tests where it is the
// release and the build recorded); the values are the page's own, which the support table says.

import { isMainThread } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../globals.js'
import type { ProcessReport } from '../globals-types.js'
import { linuxOsConstants } from './support/linux-os.js'

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  if (target.process === undefined) throw new Error('setup failed')
  return target.process
}

function outcome (fn: () => unknown): unknown {
  try {
    const value = fn()
    return { returned: value === undefined ? 'undefined' : value }
  } catch (error) {
    const thrown = error as Error & { code?: string }
    return { name: thrown.constructor.name, code: thrown.code, message: thrown.message, text: String(thrown), keys: Object.keys(thrown) }
  }
}

const official = isMainThread && process.versions.node === NODE_IDENTITY.node && process.platform === 'linux' && process.arch === 'x64' &&
  (process.config.variables as Record<string, unknown>)['node_shared'] === false
const nodeReport = (globalThis.process as unknown as { report: ProcessReport }).report

const FILES = Symbol.for('orivon.process.fs')
const slot = globalThis as unknown as Record<symbol, unknown>
afterEach(() => { Reflect.deleteProperty(slot, FILES) })

const TOP_KEYS = [
  'header', 'javascriptStack', 'javascriptHeap', 'nativeStack', 'resourceUsage', 'uvthreadResourceUsage', 'libuv', 'workers',
  'environmentVariables', 'userLimits', 'sharedObjects'
]
const HEADER_KEYS = [
  'reportVersion', 'event', 'trigger', 'filename', 'dumpEventTime', 'dumpEventTimeStamp', 'processId', 'threadId', 'cwd', 'commandLine',
  'nodejsVersion', 'glibcVersionRuntime', 'glibcVersionCompiler', 'wordSize', 'arch', 'platform', 'componentVersions', 'release',
  'osName', 'osRelease', 'osVersion', 'osMachine', 'cpus', 'networkInterfaces', 'host'
]

describe('the settings of process.report', () => {
  it('are Node\'s own, in its order, with its defaults', () => {
    const { report } = install()
    expect(Object.keys(report)).toEqual([
      'writeReport', 'getReport', 'directory', 'filename', 'compact', 'excludeNetwork', 'signal', 'reportOnFatalError', 'reportOnSignal',
      'reportOnUncaughtException', 'excludeEnv'
    ])
    expect({ ...report }).toMatchObject({
      directory: '', filename: '', compact: false, excludeNetwork: false, signal: 'SIGUSR2', reportOnFatalError: false,
      reportOnSignal: false, reportOnUncaughtException: false, excludeEnv: false
    })
    expect([report.writeReport.length, report.getReport.length]).toEqual([2, 1])
    expect(Object.getOwnPropertyDescriptor(report, 'directory')).toMatchObject({ enumerable: true, configurable: true })
    expect(typeof Object.getOwnPropertyDescriptor(report, 'directory')?.get).toBe('function')
  })

  it('keep what is set, and a setting is per page', () => {
    const { report } = install()
    report.directory = '/tmp'
    report.filename = 'a.json'
    report.compact = true
    report.signal = 'SIGTERM'
    report.excludeEnv = true
    expect({ ...report }).toMatchObject({ directory: '/tmp', filename: 'a.json', compact: true, signal: 'SIGTERM', excludeEnv: true })
  })

  const BAD: Array<[string, unknown, string]> = [
    ['compact', 'x', 'The "compact" argument must be of type boolean. Received type string (\'x\')'],
    ['compact', undefined, 'The "compact" argument must be of type boolean. Received undefined'],
    ['compact', null, 'The "compact" argument must be of type boolean. Received null'],
    ['compact', 1, 'The "compact" argument must be of type boolean. Received type number (1)'],
    ['directory', 5, 'The "directory" argument must be of type string. Received type number (5)'],
    ['directory', undefined, 'The "directory" argument must be of type string. Received undefined'],
    ['filename', null, 'The "filename" argument must be of type string. Received null'],
    ['filename', 5, 'The "filename" argument must be of type string. Received type number (5)'],
    ['reportOnFatalError', 'x', 'The "trigger" argument must be of type boolean. Received type string (\'x\')'],
    ['reportOnSignal', 1, 'The "trigger" argument must be of type boolean. Received type number (1)'],
    ['reportOnUncaughtException', 'x', 'The "trigger" argument must be of type boolean. Received type string (\'x\')'],
    ['excludeNetwork', 'x', 'The "excludeNetwork" argument must be of type boolean. Received type string (\'x\')'],
    ['excludeEnv', 'x', 'The "excludeEnv" argument must be of type boolean. Received type string (\'x\')'],
    ['signal', 5, 'The "signal" argument must be of type string. Received type number (5)'],
    ['signal', null, 'The "signal" argument must be of type string. Received null']
  ]

  it.each(BAD)('%s = %s is refused as Node refuses it', (name, value, message) => {
    const report = install().report as unknown as Record<string, unknown>
    const before = report[name]
    const answer = outcome(() => { report[name] = value })
    expect(answer).toEqual({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message, text: `TypeError [ERR_INVALID_ARG_TYPE]: ${message}`, keys: ['code'] })
    expect(report[name]).toBe(before)
    if (official) expect(outcome(() => { (nodeReport as unknown as Record<string, unknown>)[name] = value })).toEqual(answer)
  })

  it('refuses a signal Node does not know, and tells a lower case one from a name it has never heard', () => {
    const { report } = install()
    expect(outcome(() => { report.signal = 'sigusr2' })).toMatchObject({
      name: 'TypeError', code: 'ERR_UNKNOWN_SIGNAL', message: 'Unknown signal: sigusr2 (signals must use all capital letters)'
    })
    expect(outcome(() => { report.signal = 'SIGFOO' })).toMatchObject({ code: 'ERR_UNKNOWN_SIGNAL', message: 'Unknown signal: SIGFOO' })
    expect(report.signal).toBe('SIGUSR2')
    if (official) {
      for (const signal of ['sigusr2', 'SIGFOO', 'constructor', '']) {
        expect(outcome(() => { report.signal = signal })).toEqual(outcome(() => { nodeReport.signal = signal }))
      }
    }
  })

  it('accepts every signal of Linux', () => {
    const { report } = install()
    // The names Node on Linux has: macOS adds SIGINFO and Windows has SIGBREAK, so off Linux the list is the shim's own table.
    for (const signal of Object.keys(linuxOsConstants.signals)) {
      expect(outcome(() => { report.signal = signal }), signal).toEqual({ returned: 'undefined' })
    }
  })
})

describe('process.report.getReport()', () => {
  it('has Node\'s keys, in its order, and a header of Node\'s 25 keys', () => {
    const { report } = install()
    const document = report.getReport()
    expect(Object.keys(document)).toEqual(TOP_KEYS)
    expect(Object.keys(document['header'] as object)).toEqual(HEADER_KEYS)
    expect(Object.keys(document['javascriptHeap'] as object)).toHaveLength(15)
    expect(Object.keys((document['javascriptHeap'] as { heapSpaces: object }).heapSpaces)).toHaveLength(13)
    expect(Object.keys(document['userLimits'] as object)).toHaveLength(10)
    expect(Object.keys(document['resourceUsage'] as object)).toEqual([
      'free_memory', 'total_memory', 'rss', 'constrained_memory', 'available_memory', 'userCpuSeconds', 'kernelCpuSeconds',
      'cpuConsumptionPercent', 'userCpuConsumptionPercent', 'kernelCpuConsumptionPercent', 'maxRss', 'pageFaults', 'fsActivity'
    ])
    expect(report.getReport()).not.toBe(document)
  })

  it.skipIf(!official)('has the keys of the report the Node running the tests makes', () => {
    const { report } = install()
    const document = report.getReport()
    const real = nodeReport.getReport()
    expect(Object.keys(document)).toEqual(Object.keys(real))
    expect(Object.keys(document['header'] as object)).toEqual(Object.keys(real['header'] as object))
    expect(Object.keys(document['javascriptHeap'] as object)).toEqual(Object.keys(real['javascriptHeap'] as object))
    expect(Object.keys((document['javascriptHeap'] as { heapSpaces: object }).heapSpaces)).toEqual(Object.keys((real['javascriptHeap'] as { heapSpaces: object }).heapSpaces))
    expect(Object.keys(document['resourceUsage'] as object)).toEqual(Object.keys(real['resourceUsage'] as object))
    expect(Object.keys(document['uvthreadResourceUsage'] as object)).toEqual(Object.keys(real['uvthreadResourceUsage'] as object))
    expect(Object.keys(document['userLimits'] as object)).toEqual(Object.keys(real['userLimits'] as object))
    const header = document['header'] as Record<string, unknown>
    const realHeader = real['header'] as Record<string, unknown>
    for (const key of ['reportVersion', 'event', 'trigger', 'filename', 'threadId', 'nodejsVersion', 'glibcVersionCompiler', 'wordSize', 'arch', 'platform', 'osName', 'osMachine', 'release', 'componentVersions']) {
      expect(header[key], key).toEqual(realHeader[key])
    }
  })

  it('names the program from the page\'s `process`', () => {
    const page = install()
    const header = page.report.getReport()['header'] as Record<string, unknown>
    expect(header).toMatchObject({
      reportVersion: 5, event: 'JavaScript API', trigger: 'GetReport', filename: null, processId: page.pid, threadId: 0,
      cwd: page.cwd(), nodejsVersion: page.version, wordSize: 64, arch: 'x64', platform: 'linux', osName: 'Linux', osMachine: 'x86_64'
    })
    expect(header['commandLine']).toEqual(['node'])
    expect(header['release']).toEqual({ name: 'node', lts: 'Krypton', headersUrl: page.release['headersUrl'], sourceUrl: page.release['sourceUrl'] })
    expect(header['componentVersions']).toEqual(Object.fromEntries(Object.entries(page.versions).sort(([a], [b]) => a < b ? -1 : 1)))
    expect(Object.keys(header['componentVersions'] as object)[0]).toBe('acorn')
    expect(header['dumpEventTime']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(typeof header['dumpEventTimeStamp']).toBe('string')
    expect(Math.abs(Number(header['dumpEventTimeStamp']) - Date.now())).toBeLessThan(5000)
    expect(Array.isArray(header['cpus'])).toBe(true)
    expect((header['cpus'] as unknown[]).length).toBeGreaterThan(0)
  })

  it('leaves out the environment with excludeEnv and the network with excludeNetwork', () => {
    const page = install()
    page.env['FOUND'] = 'yes'
    expect((page.report.getReport()['environmentVariables'] as Record<string, string>)['FOUND']).toBe('yes')
    page.report.excludeEnv = true
    page.report.excludeNetwork = true
    const document = page.report.getReport()
    expect(Object.keys(document)).toEqual(TOP_KEYS.filter((key) => key !== 'environmentVariables'))
    expect(Object.keys(document['header'] as object)).toEqual(HEADER_KEYS.filter((key) => key !== 'networkInterfaces'))
  })

  it('describes the error it is given, or a synthetic one, as Node does', () => {
    const { report } = install()
    expect((report.getReport()['javascriptStack'] as Record<string, unknown>)).toMatchObject({
      message: 'Error [ERR_SYNTHETIC]: JavaScript Callstack', errorProperties: { code: 'ERR_SYNTHETIC' }
    })
    const failure = Object.assign(new Error('x'), { code: 'EFOO', extra: 5, nested: { a: 1 } })
    const described = report.getReport(failure)['javascriptStack'] as { message: string, stack: string[], errorProperties: Record<string, string> }
    expect(described.message).toBe('Error: x')
    expect(described.errorProperties).toEqual({ code: 'EFOO', extra: '5', nested: '[object Object]' })
    expect(Array.isArray(described.stack)).toBe(true)
    expect(described.stack.length).toBeGreaterThan(0)
    expect(described.stack.every((line) => line.startsWith('at '))).toBe(true)
    const named = Object.assign(new Error('y'), { name: 'Custom' })
    expect((report.getReport(named)['javascriptStack'] as { message: string }).message).toBe('Custom: y')
    expect(report.getReport({})['javascriptStack']).toEqual({ message: 'No stack.', stack: ['Unavailable.'], errorProperties: {} })
    expect(report.getReport({ message: 'm', stack: 'S' } as object)['javascriptStack']).toEqual({ message: 'S', errorProperties: {} })
  })

  it.each([[5, 'type number (5)'], ['x', "type string ('x')"], [null, 'null'], [[], 'an instance of Array'], [() => {}, 'function ']])('refuses %s as the error, as Node does', (value, received) => {
    const { report } = install()
    const answer = outcome(() => report.getReport(value as object))
    expect(answer).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: `The "err" argument must be of type object. Received ${received}` })
    if (official) expect(answer).toEqual(outcome(() => nodeReport.getReport(value as object)))
  })
})

describe('process.report.writeReport()', () => {
  /** A page whose `fs` slot records what is written, as fs/fs.ts fills it. */
  function withFiles (fail?: { errno: number }): { page: ShimProcess, written: Array<{ path: string, data: string }>, stderr: string[] } {
    const written: Array<{ path: string, data: string }> = []
    slot[FILES] = {
      writeFileSync: (path: string, data: string) => {
        if (fail !== undefined) throw Object.assign(new Error('failed'), fail)
        written.push({ path, data })
      }
    }
    const page = install()
    const stderr: string[] = []
    vi.spyOn(page.stderr, 'write').mockImplementation((chunk) => { stderr.push(String(chunk)); return true })
    return { page, written, stderr }
  }

  it('writes the document as JSON to the file, and answers the name, with what Node prints on stderr', () => {
    const { page, written, stderr } = withFiles()
    expect(page.report.writeReport('out.json')).toBe('out.json')
    expect(written).toHaveLength(1)
    expect(written[0]?.path).toBe('out.json')
    const document = JSON.parse(written[0]?.data ?? '') as Record<string, Record<string, unknown>>
    expect(Object.keys(document)).toEqual(TOP_KEYS)
    expect(document['header']).toMatchObject({ event: 'JavaScript API', trigger: 'API', filename: 'out.json' })
    expect(written[0]?.data.split('\n').length).toBeGreaterThan(100)
    expect(written[0]?.data.endsWith('}\n')).toBe(true)
    expect(stderr).toEqual(['\nWriting Node.js report to file: out.json\nNode.js report completed\n'])
  })

  it('names the file report.<date>.<time>.<pid>.0.<sequence>.json when none is given, and puts it in the directory set', () => {
    const { page, written } = withFiles()
    const first = page.report.writeReport()
    expect(first).toMatch(new RegExp(`^report\\.\\d{8}\\.\\d{6}\\.${String(page.pid)}\\.0\\.001\\.json$`))
    page.report.directory = '/out/'
    const second = page.report.writeReport({})
    expect(second).toMatch(new RegExp(`^report\\.\\d{8}\\.\\d{6}\\.${String(page.pid)}\\.0\\.002\\.json$`))
    page.report.filename = 'named.json'
    expect(page.report.writeReport()).toBe('named.json')
    expect(written.map((file) => file.path)).toEqual([first, `/out/${second}`, '/out/named.json'])
    expect(page.report.writeReport('given.json')).toBe('given.json')
    expect(written[3]?.path).toBe('given.json')
  })

  it('takes the error first when the file is left out, as Node does, and writes one line with `compact`', () => {
    const { page, written } = withFiles()
    page.report.compact = true
    page.report.writeReport(new Error('boom'))
    expect(written[0]?.data.split('\n')).toHaveLength(2)
    const document = JSON.parse(written[0]?.data ?? '') as { javascriptStack: { message: string } }
    expect(document.javascriptStack.message).toBe('Error: boom')
    page.report.writeReport('a.json', new Error('again'))
    expect((JSON.parse(written[1]?.data ?? '') as { javascriptStack: { message: string } }).javascriptStack.message).toBe('Error: again')
  })

  it.each([
    [[5], 'The "file" argument must be of type string. Received type number (5)'],
    [[null], 'The "file" argument must be of type string. Received null'],
    [['a.json', 5], 'The "err" argument must be of type object. Received type number (5)'],
    [[undefined, 'x'], 'The "err" argument must be of type object. Received type string (\'x\')']
  ])('refuses %j as Node does, before it writes anything', (args, message) => {
    const { page, written } = withFiles()
    expect(outcome(() => page.report.writeReport(...(args as [string])))).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message })
    expect(written).toEqual([])
  })

  it('throws what a missing folder throws where the page has no `fs`, and answers \'\' with Node\'s line where the file cannot be written', () => {
    const page = install()
    expect(outcome(() => page.report.writeReport('x.json'))).toMatchObject({
      name: 'Error', code: 'ENOENT', message: "ENOENT: no such file or directory, open 'x.json'"
    })
    const failing = withFiles({ errno: -13 })
    expect(failing.page.report.writeReport('/root/x.json')).toBe('')
    expect(failing.stderr).toEqual(['\nFailed to open Node.js report file: /root/x.json (errno: 13)\n'])
  })

  it('writes a report when a signal the process was asked to report on arrives', () => {
    const { page, written } = withFiles()
    page.report.reportOnSignal = true
    expect(page.listenerCount('SIGUSR2')).toBe(1)
    page.emit('SIGUSR2', 'SIGUSR2')
    expect(written).toHaveLength(1)
    expect(JSON.parse(written[0]?.data ?? '')).toMatchObject({ header: { event: 'SIGUSR2', trigger: 'Signal' } })
    page.report.signal = 'SIGTERM'
    expect([page.listenerCount('SIGUSR2'), page.listenerCount('SIGTERM')]).toEqual([0, 1])
    page.report.reportOnSignal = false
    expect(page.listenerCount('SIGTERM')).toBe(0)
  })
})
