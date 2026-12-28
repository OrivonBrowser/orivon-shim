// Builds the shell engine: the `just-bash` shell (a parser and interpreter for bash's language, with the usual
// utilities written in JavaScript), the three packages its browser build imports, and modern-tar for `tar`, bundled
// by esbuild into the one module src/shim/shell/engine.generated.mjs. No code of ours is in it, past the edits of
// `PATCHES`. A package of the npm registry is fetched at a fixed version and its SHA-256 checked, because just-bash's own dependencies hold native
// optional ones, which this package's installs must never fetch.
//
//   node --experimental-strip-types scripts/build-shell-engine.ts [--source <folder>]   write the module
//
// `--source` (or SHELL_SOURCE_DIR) names a folder already holding the unpacked packages as <folder>/<name>/; left out,
// the tarballs are fetched into a temporary folder. The test src/shim/shell/tests/engine.test.ts runs this through
// ORIVON_WRITE_SHELL_ENGINE=1.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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

/** What just-bash's own browser build already holds, bundled into it: fetched for their licences alone. */
export const INLINED = [
  { name: 're2js', version: '2.10.0', sha256: '5c208af14c130ec211e69c2deb190b526785abf16435307c242f2125b9de206f' },
  { name: 'ieee754', version: '1.2.1', sha256: '8ef14b9b397e339db89db97881fb714f49319d8f0eb1275901f45567b28f9dac' },
  { name: 'file-type', version: '21.3.4', sha256: '1fbe3e298dfbfa1854600b7891c237a1d2fccaa644f1945919516480206002c9' },
  { name: 'token-types', version: '6.1.2', sha256: 'eb4820714d28f6dad949d392e7b74ec919ae3b120421240a032027bf2bd25f41' },
  { name: 'strtok3', version: '10.3.5', sha256: '58595fe65b2340514ea1c74dbae2bc4d8e5049c4d060cc38eed745da48fa7c96' },
  { name: '@tokenizer/inflate', version: '0.4.1', sha256: '41f6a60b13cf29eebdd06723223dc68ff1d47721d56e4fef93d2d450167d9dc0' },
  { name: '@tokenizer/token', version: '0.3.0', sha256: '911758ceca239c8e5372700eedfbbd514f16d3c117b5af0a648f6e720487c209' },
  { name: '@borewit/text-codec', version: '0.2.2', sha256: '991d87763add805a12d5b3e67b201476681a5b738d8dcb9229bed1df755acba0' },
  { name: 'uint8array-extras', version: '1.5.0', sha256: '65834dc9ce7ecceff4334a14796c85960cbf665d09364698bf3196ceed04d677' },
  { name: 'debug', version: '4.4.3', sha256: '89c1ac9c946ee8905a875837114528e97eeae35e03be3190584b2216af43e4a7' },
  { name: 'ms', version: '2.1.3', sha256: 'f6616e15e530ed552f9daa2d3ce71963947c6bc7c98c9b64fd3e673fd02622c6' }
] as const

export const GENERATED_MODULE = fileURLToPath(new URL('../src/shim/shell/engine.generated.mjs', import.meta.url))
export const LICENCE_FILE = fileURLToPath(new URL('../src/shim/shell/LICENSES.engine.txt', import.meta.url))

/**
 * The edits made to just-bash, each of which must find its place exactly `count` times.
 *
 * PATH: how the engine searches it, over files that hold the system's programs (src/shim/system-programs.ts). It runs
 * a command of its own for a name it finds no file for, whether or not `/usr/bin` is there, since the shell's own names
 * and the app's programs have no file; and `/usr/local/bin/<name>` is its command as `/bin/<name>` is.
 *
 * Quoting: quoted text is data wherever it sits, as in `sh`. A word that begins `{`, a word that holds `name[` or `@(`, brace
 * expansion's commas and braces, and the elements of `declare`, `local`, `typeset` or `readonly` arrays are all read
 * with their quotes.
 */
export const PATCHES: ReadonlyArray<{ readonly find: RegExp, readonly replace: string, readonly count: number }> = [
  { find: /!await ([\w$]+)\.fs\.exists\("\/usr\/bin"\)/g, replace: '!0', count: 1 },
  { find: /([\w$]+)===`\/usr\/bin\/\$\{([\w$]+)\}`/g, replace: '$&||$1===`/usr/local/bin/${$2}`', count: 1 },
  // A word that begins `{` is read by the reader of every other word: the one of its own took no notice of quotes.
  {
    find: /this\.scanBraceExpansion\(([\w$]+)\)!==null\?this\.readWordWithBraceExpansion\(\1,([\w$]+),([\w$]+)\):this\.scanLiteralBraceWord\(\1\)!==null\?this\.readWordWithBraceExpansion\(\1,\2,\3\):/g,
    replace: 'this.scanBraceExpansion($1)!==null||this.scanLiteralBraceWord($1)!==null?this.readWord($1,$2,$3):',
    count: 1
  },
  // Inside `name[...]` a quote, an escape or a substitution is still read as one.
  { find: /if\(([\w$]+)>0\)\{if\(([\w$]+)===`\n`\)break;/g, replace: 'if($1>0&&!"\'\\"\\\\$$`".includes($2)){if($2===`\n`)break;', count: 1 },
  // Brace expansion: a comma or a brace that is quoted or escaped is text. `orivonSkip` answers where what starts at `i` ends.
  {
    find: /function ([\w$]+)\(([\w$]+)\)\{let ([\w$]+)=\[\],([\w$]+)=0,([\w$]+)=0;for\(let ([\w$]+)=0;\6<\2\.length;\6\+\+\)\{let ([\w$]+)=\2\[\6\];\7==="\{"/g,
    replace: 'function orivonSkip(t,i){const c=t[i];if(c==="\\\\")return i+1;const d=c==="$$"&&t[i+1]==="\'";if(c==="\'"){const e=t.indexOf("\'",i+1);return e<0?i:e}if(c===\'"\'||c==="`"||d){const q=d?"\'":c;for(let j=i+(d?2:1);j<t.length;j++){if(t[j]==="\\\\")j++;else if(t[j]===q)return j}return i}if(c==="$$"&&t[i+1]==="("){let n=1;for(let j=i+2;j<t.length;j++){if(t[j]==="(")n++;else if(t[j]===")"){if(--n===0)return j}else j=orivonSkip(t,j)}}return i}function $1($2){let $3=[],$4=0,$5=0;for(let $6=0;$6<$2.length;$6++){const k=orivonSkip($2,$6);if(k!==$6){$6=k;continue}let $7=$2[$6];$7==="{"',
    count: 1
  },
  {
    find: /for\(let ([\w$]+)=0;\1<([\w$]+)\.length;\1\+\+\)\{let ([\w$]+)=\2\[\1\];if\(\3==="\{"\)([\w$]+)\.length>0&&/g,
    replace: 'for(let $1=0;$1<$2.length;$1++){const k=orivonSkip($2,$1);if(k!==$1){$1=k;continue}let $3=$2[$1];if($3==="{")$4.length>0&&',
    count: 1
  },
  // `@(...)` and its like end at a parenthesis that is not quoted, where the word is read and where it is cut in parts.
  {
    find: /for\(;([\w$]+)<([\w$]+);\)\{let ([\w$]+)=([\w$]+)\[\1\];if\(\3==="\\\\"&&\1\+1<\2\)\{\1\+=2;continue\}(?=if\(\3===`\n`\)break;if\("@\*\+\?!")/g,
    replace: 'for(;$1<$2;){let $3=$4[$1];const k=orivonSkip($4,$1);if(k!==$1){$1=k+1;continue}',
    count: 1
  },
  {
    find: /for\(;([\w$]+)<([\w$]+)\.length(&&[\w$]+>0)?;\)\{let ([\w$]+)=\2\[\1\];if\(\4==="\\\\"\)\{\1\+=2;continue\}(?=if\("@\*\+\?!")/g,
    replace: 'for(;$1<$2.length$3;){let $4=$2[$1];const k=orivonSkip($2,$1);if(k!==$1){$1=k+1;continue}',
    count: 2
  },
  // A bracket of a glob pattern ends before quoted words: what they hold is not split, or read as a pattern.
  {
    find: /\{([\w$]+)=-1;break\}if\(([\w$]+)==="'"\)\{let ([\w$]+)=([\w$]+)\(([\w$]+),"'",([\w$]+)\+1,([\w$]+),([\w$]+)\);if\(\3!==-1\)\{\6=\3\+1;continue\}\}/g,
    replace: '{$1=-1;break}if($2==="\'"){let $3=$4($5,"\'",$6+1,$7,$8);if($3!==-1){const q=$5.slice($6+1,$3);if(q.length>1&&/\\S/.test(q)&&/[\\s*?]/.test(q)){$1=-1;break}$6=$3+1;continue}}',
    count: 1
  },
  // A word with a glob character and quoted text that matches no file stays one word: quoted text is never split.
  {
    find: /(function [\w$]+\([\w$]+,[\w$]+,[\w$]+,[\w$]+,([\w$]+),[\w$]+\)\{let [\w$]+=[\w$]+\.some\(([\w$]+)=>\3\.type==="Glob"\);if\(![\w$]+\.state\.options\.noglob&&[\w$]+\)\{.{0,300}?let [\w$]+=[\w$]+\([\w$]+\);)if\(!/g,
    replace: '$1if(!$2&&!',
    count: 1
  },
  // With one element left there is nothing to expand: the braces and what they hold are the word as written.
  { find: /if\(([\w$]+)\.includes\(","\)&&([\w$]+)\)\{let ([\w$]+)=([\w$]+)\(\1\),/g, replace: 'if($1.includes(",")&&$4($1).length<2)return null;$&', count: 1 },
  // An array given to `declare` and its like is handed on as it was written.
  {
    find: /let ([\w$]+)=([\w$]+)\(([\w$]+)\);\3\.expect\(([\w$]+)\.RPAREN\);let ([\w$]+)=\1\.map\([\w$]+=>[\w$]+\(\3,[\w$]+\)\),/g,
    replace: 'const from=$3.pos;$2($3);const words=$3.tokens.slice(from,$3.pos).filter(x=>x.type!==$4.NEWLINE&&x.type!==$4.COMMENT);$3.expect($4.RPAREN);let $5=words.map((x,i)=>(i>0&&words[i-1].end!==x.start?" ":"")+$3.getInput().slice(x.start,x.end)),',
    count: 1
  },
  // Each element, its quotes gone, is quoted again before `declare` reads it: one that starts with a quote is text too.
  { find: /&&!([\w$]+)\.startsWith\("'"\)&&!\1\.startsWith\('"'\)\?/g, replace: '?', count: 1 },
  { find: /(\[2\]\.replace\(\/\\\\\/g,"\\\\\\\\"\)\.)replace\(\/"\/g,'\\\\"'\);/g, replace: '$1replace(/["$$`]/g,"\\\\$$&");', count: 1 }
]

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
  const url = `https://registry.npmjs.org/${name}/-/${name.replace(/^@[^/]+\//, '')}-${version}.tgz`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${String(response.status)}`)
  const tarball = Buffer.from(await response.arrayBuffer())
  const hash = createHash('sha256').update(tarball).digest('hex')
  if (hash !== sha256) throw new Error(`${url} hashes to ${hash}, not ${sha256}`)
  const archive = join(scratch, `${name.replace('/', '-')}.tgz`)
  writeFileSync(archive, tarball)
  mkdirSync(join(scratch, name), { recursive: true })
  const done = spawnSync('tar', ['-xzf', archive, '-C', join(scratch, name), '--strip-components=1'])
  if (done.status !== 0) throw new Error(`tar failed: ${String(done.stderr)}`)
}

export interface BuiltShell {
  code: string
  licences: string
}

/** The package's own licence file; one that ships none names its licence and author in `package.json`. */
function licenceOf (folder: string): string {
  const file = readdirSync(folder).find((name) => /^licen[cs]e(\.\w+)?$/i.test(name))
  if (file !== undefined) return readFileSync(join(folder, file), 'utf8').replace(/\r\n/g, '\n').trim()
  const { license, author } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { license: string, author?: string | { name: string } }
  if (license !== 'MIT') throw new Error(`${folder} ships no licence file`)
  const holder = typeof author === 'string' ? author : author?.name ?? 'the authors'
  return `The MIT License (MIT)\n\nCopyright (c) ${holder}\n\n${MIT_TERMS}`
}

const MIT_TERMS = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`

export async function buildShellEngine (source?: string): Promise<BuiltShell> {
  const given = source ?? process.env.SHELL_SOURCE_DIR
  const scratch = mkdtempSync(join(tmpdir(), 'orivon-shell-'))
  try {
    const root = given ?? scratch
    if (given === undefined) for (const { name, version, sha256 } of [...PACKAGES, ...INLINED]) await unpack(name, version, sha256, scratch)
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
    const licences = [...PACKAGES, ...INLINED].map(({ name, version }) => `${name} ${version}\n\n${licenceOf(at(name))}\n`).join('\n---\n\n')
    return { code: (result.outputFiles[0] as { text: string }).text, licences }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export function renderGeneratedModule (built: BuiltShell): string {
  const list = PACKAGES.map(({ name, version }) => `${name} ${version}`).join(', ')
  return `/*!
 * ${list}, bundled into this module. Their licences, and those of what just-bash holds bundled, are in LICENSES.engine.txt beside it.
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
