// Builds the shell engine: the `just-bash` shell (a parser and interpreter for bash's language, with the usual
// utilities written in JavaScript), the three packages its browser build imports, and modern-tar for `tar`, bundled
// by esbuild into the one module src/shim/shell/engine.generated.mjs. No code of ours is in it, past the two edits of
// `PATCHES`. A package of the npm
// registry is fetched at a fixed version and its SHA-256 checked, because just-bash's own dependencies hold native
// optional ones, which this package's installs must never fetch.
//
//   node --experimental-strip-types scripts/build-shell-engine.ts [--source <folder>]   write the module
//
// `--source` (or SHELL_SOURCE_DIR) names a folder already holding the unpacked packages as <folder>/<name>/; left out,
// the tarballs are fetched into a temporary folder. The test src/shim/shell/tests/engine.test.ts runs this through
// ORIVON_WRITE_SHELL_ENGINE=1.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

export const PACKAGES = [
  { name: 'just-bash', version: '3.6.5', sha256: '9b01f95474bcafa4a2a5e35c1841551490235fc546419cc0308624615d5a44cb' },
  { name: 'diff', version: '8.0.4', sha256: 'ef51327ad58243cf533326219f5ebaa5029280bd0fafcc11f7c23156639593d6' },
  { name: 'sprintf-js', version: '1.1.3', sha256: '9a8537928cdd2e987055f5cf38ae19db4a2d4b71c46648a51f15698a48deaeb6' },
  { name: 'turndown', version: '7.2.4', sha256: '05f61bc3f0aeca5e5cd7f1b5492e26b9040bb00708cd41fb1b0f7b216e296fa0' },
  { name: 'modern-tar', version: '0.8.7', sha256: 'e123892f6f04ee5deef45725f582f33eeafa8157e436374fb56e2b814ab9a556' }
] as const

export const GENERATED_MODULE = fileURLToPath(new URL('../src/shim/shell/engine.generated.mjs', import.meta.url))
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/shell/LICENSES.engine.txt', import.meta.url))

/**
 * How the engine searches PATH, over files that hold the system's programs (src/shim/system-programs.ts). It runs a
 * command of its own for a name it finds no file for, whether or not `/usr/bin` is there, since the shell's own names
 * and the app's programs have no file; and `/usr/local/bin/<name>` is its command as `/bin/<name>` is.
 */
export const PATCHES = [
  { find: /!await ([\w$]+)\.fs\.exists\("\/usr\/bin"\)/g, replace: '!0', count: 1 },
  { find: /([\w$]+)===`\/usr\/bin\/\$\{([\w$]+)\}`/g, replace: '$&||$1===`/usr/local/bin/${$2}`', count: 1 }
] as const

function patched (source: string): string {
  return PATCHES.reduce((code, { find, replace, count }) => {
    const found = code.match(find)?.length ?? 0
    if (found !== count) throw new Error(`${String(find)} is in just-bash ${String(found)} times, not ${String(count)}`)
    return code.replace(find, replace)
  }, source)
}

/** What the module exports: the shell, and tar's two ends. */
const ENTRY = `
export { Bash, InMemoryFs, defineCommand, getCommandNames } from 'just-bash/dist/bundle/browser.js'
export { packTar, unpackTar } from 'modern-tar'
`

async function unpack (name: string, version: string, sha256: string, scratch: string): Promise<void> {
  const url = `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${String(response.status)}`)
  const tarball = Buffer.from(await response.arrayBuffer())
  const hash = createHash('sha256').update(tarball).digest('hex')
  if (hash !== sha256) throw new Error(`${url} hashes to ${hash}, not ${sha256}`)
  const archive = join(scratch, `${name}.tgz`)
  writeFileSync(archive, tarball)
  mkdirSync(join(scratch, name), { recursive: true })
  const done = spawnSync('tar', ['-xzf', archive, '-C', join(scratch, name), '--strip-components=1'])
  if (done.status !== 0) throw new Error(`tar failed: ${String(done.stderr)}`)
}

export interface BuiltShell {
  code: string
  licences: string
}

export async function buildShellEngine (source?: string): Promise<BuiltShell> {
  const given = source ?? process.env.SHELL_SOURCE_DIR
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-shell-'))
  try {
    const root = given ?? scratch
    if (given === undefined) for (const { name, version, sha256 } of PACKAGES) await unpack(name, version, sha256, scratch)
    const at = (path: string): string => join(root, path)
    const result = await build({
      stdin: { contents: ENTRY, resolveDir: root, sourcefile: 'shell-entry.js', loader: 'js' },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      minify: true,
      legalComments: 'none',
      plugins: [{
        name: 'patches',
        setup (bundler) {
          bundler.onLoad({ filter: /just-bash[\\/]dist[\\/]bundle[\\/]browser\.js$/ }, (loaded) => ({ contents: patched(readFileSync(loaded.path, 'utf8')), loader: 'js' }))
        }
      }],
      // The shim's own zlib answers the gzip commands: the page's `node:zlib`.
      external: ['node:zlib'],
      alias: {
        'just-bash/dist/bundle/browser.js': at('just-bash/dist/bundle/browser.js'),
        diff: at('diff/libesm/index.js'),
        'sprintf-js': at('sprintf-js/src/sprintf.js'),
        turndown: at('turndown/lib/turndown.browser.es.js'),
        'modern-tar': at('modern-tar/dist/web/index.js')
      }
    })
    const licences = PACKAGES.map(({ name, version }) => `${name} ${version}\n\n${readFileSync(join(root, name, 'LICENSE'), 'utf8').trim()}\n`).join('\n---\n\n')
    return { code: (result.outputFiles[0] as { text: string }).text, licences }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export function renderGeneratedModule (built: BuiltShell): string {
  const list = PACKAGES.map(({ name, version }) => `${name} ${version}`).join(', ')
  return `/*!
 * ${list}, bundled into this module. Their licences are in LICENSES.engine.txt beside it.
 */
// Generated by scripts/build-shell-engine.ts. Do not hand-edit: rewrite it with
// ORIVON_WRITE_SHELL_ENGINE=1 npx vitest run src/shim/shell/tests/engine.test.ts
${built.code}`
}

export async function writeShellEngine (source?: string): Promise<void> {
  const built = await buildShellEngine(source)
  writeFileSync(GENERATED_MODULE, renderGeneratedModule(built))
  writeFileSync(LICENCE_FILE, built.licences)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const flag = process.argv.indexOf('--source')
  await writeShellEngine(flag === -1 ? undefined : process.argv[flag + 1])
}
