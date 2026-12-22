// The same line run by this computer's `/bin/sh` and by the shim's `exec`: what it writes, its exit status and the
// files it leaves. The paths differ (a temporary folder here, the app's root there), so a line prints none of them.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { exec } from '../../child-process/index.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const LINES: readonly string[] = [
  'echo hi', "echo 'a  b'   c", 'echo "a \\"quoted\\" $((1+2))"', 'A=1; B="$A two"; echo "$B" ${#B}', 'x=file.tar.gz; echo ${x%.gz} ${x%%.*} ${x#*.} ${x##*.}',
  'echo ${missing:-fallback} ${missing:=set} $missing', 'echo $((7/2)) $((7%3)) $((2*(3+4)))', 'true && echo yes || echo no', 'false && echo yes || echo no',
  'false; echo $?', 'echo one; echo two', 'echo abc | tr a-z A-Z', "printf 'b\\na\\nc\\n' | sort", "printf 'b\\na\\nb\\n' | sort | uniq -c | awk '{ print $1, $2 }'", 'echo a b c | wc -w',
  'echo data > out.txt; cat out.txt', 'echo 1 > n; echo 2 >> n; cat n', 'echo oops >&2', 'ls nothing 2>/dev/null; echo $?', 'ls nothing 2>&1 | wc -l',
  'echo in > i; cat < i', "cat <<END\nline $((1+1))\nEND", "cat <<'END'\n$HOME\nEND", 'mkdir sub; touch sub/a.js sub/b.js; echo sub/*.js', 'echo *.none',
  'for i in 1 2 3; do echo $i; done', 'i=0; while [ $i -lt 3 ]; do i=$((i+1)); echo $i; done', 'if [ -f nothing ]; then echo y; else echo n; fi',
  'case foo.js in *.ts) echo ts;; *.js) echo js;; esac', 'f() { echo "got $1 $#"; }; f one two', 'mkdir d && cd d && echo x > y && ls', 'export FOO=bar; sh -c \'echo $FOO\'',
  'FOO=bar env | grep FOO', 'test -d . && echo dir', '[ "a" = "a" ] && echo same', 'echo start; exit 3; echo never', 'set -e; false; echo never',
  'echo $(echo nested $(echo deep))', 'echo `echo back`', '(cd /; true); echo ok', '{ echo a; echo b; } | wc -l', '! true; echo $?', 'echo a; sleep 0.05; echo b',
  "printf '%s|' x y z; echo", 'seq 3 | head -n 2', "echo a:b:c | cut -d: -f2", "echo hello | sed 's/l/L/g'", "printf '1 2\\n3 4\\n' | awk '{ s += $2 } END { print s }'",
  'echo z > z; cp z z2; mv z2 z3; rm z; ls', 'mkdir -p a/b/c; find a -type d | sort', 'echo abc | md5sum', 'echo abc | base64', 'basename /x/y.txt .txt; dirname /x/y.txt',
  "printf 'x\\ny\\n' | while read line; do echo \"<$line>\"; done", 'printf "%03d\\n" 7', 'echo -n no; echo -n newline', 'yes | head -3', 'echo a | tee copy; cat copy',
  "printf 'a\\nb\\n' | xargs echo", 'echo $#; set -- p q; echo $# $2', 'v="a b"; for w in $v; do echo $w; done; for w in "$v"; do echo $w; done', 'echo a#b # comment',
  'gzip -c /dev/null | gunzip | wc -c', 'echo hi | gzip | gunzip', 'echo tarred > t; tar -cf a.tar t; rm t; tar -xf a.tar; cat t', 'command -v ls >/dev/null && echo found',
  'command -v nosuch || echo absent', 'nosuch; echo $?', 'nosuch a b', 'echo x > /dev/null; echo $?', 'uname -s', 'echo "unclosed', 'echo )', 'if true; then',
  'cd nowhere 2>/dev/null || echo could-not', 'x=$(false); echo $?', 'echo ~ | wc -l', 'trap "" INT; echo trapped',
  'trap - INT TERM; echo untrapped', 'printf "a\\n" | { read v; echo "$v"; }', 'echo one | /bin/cat', '/bin/echo by path', 'for do', 'cat <<X | tr a b\naaa\nX'
]

/** Lines whose error words the engine cannot give as `dash` does: these compare what is written out and the status alone. */
const OWN_WORDS = new Set<string>(['if true; then'])

let disk: RealDiskFs
let folder: string

beforeEach(async () => {
  disk = await createRealDiskFs()
  folder = mkdtempSync(join(tmpdir(), 'beside-sh-'))
  // A folder below the root on both sides: the root itself cannot be listed by every `fs` call.
  mkdirSync(join(folder, 'w'))
  mkdirSync(join(disk.root, 'w'))
  vi.stubGlobal('location', { origin: 'https://app.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  rmSync(folder, { recursive: true, force: true })
  await disk.cleanup()
})

function files (root: string, at = ''): string[] {
  return readdirSync(join(root, at)).sort().flatMap((name) => {
    const path = at === '' ? name : `${at}/${name}`
    return statSync(join(root, path)).isDirectory() ? [`${path}/`, ...files(root, path)] : [`${path}=${readFileSync(join(root, path)).toString('base64')}`]
  })
}

function shim (line: string): Promise<{ stdout: string, stderr: string, code: number }> {
  return new Promise((done) => {
    exec(line, { cwd: '/orivon/app/w', env: { PATH: '/usr/bin:/bin' } }, (error, stdout, stderr) => { done({ stdout: String(stdout), stderr: String(stderr), code: Number(error?.code ?? 0) }) })
  })
}

describe('exec beside /bin/sh', () => {
  it.each(LINES)('%j', { timeout: 60_000 }, async (line) => {
    const node = spawnSync('/bin/sh', ['-c', line], { cwd: join(folder, 'w'), env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
    const ours = await shim(line)
    const expected = { stdout: node.stdout, stderr: node.stderr, code: node.status }
    if (OWN_WORDS.has(line)) expect({ ...ours, stderr: '' }).toEqual({ ...expected, stderr: '' })
    else expect(ours, line).toEqual(expected)
    // tar archives carry times, so they are compared by name alone.
    const listed = (entries: string[]): string[] => entries.map((entry) => entry.replace(/^(.*\.tar)=.*$/, '$1'))
    expect(listed(files(disk.root))).toEqual(listed(files(folder)))
  })
})
