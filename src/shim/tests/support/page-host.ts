// The system the page under test runs on: Linux, on every machine the tests run on. `fs` and the WASI hosts read
// `navigator.platform` to keep Windows' and macOS' own rules (fs/host-system.ts), and Node answers that of the machine. A
// test of one of those rules names its system with `vi.stubGlobal('navigator', ...)`.

const { navigator: host } = globalThis
// orivon:locked-global -- the test process's own navigator, configurable, never a page's
Object.defineProperty(host, 'platform', { value: 'Linux x86_64', configurable: true })
