// Reference: Node on Linux.
// The same line run by this computer's `/bin/sh` and by the shim's `exec`: what it writes, its exit status and the
// files it leaves. The paths differ (a temporary folder here, the app's root there), so a line prints none of them.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, linkSync, symlinkSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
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
  "printf 'x\\ny\\n' | while read line; do echo \"<$line>\"; done", 'printf "%03d\\n" 7', 'echo nosuch > bad.sh; sh bad.sh; sh ./bad.sh', "printf '\\303\\251 \\0101 é\\n'", "echo '\\0303\\0251 é'", "printf '\\303\\251' | wc -c", "x=$(printf '\\303\\251'); echo \"<$x>\"", 'echo -n no; echo -n newline', 'yes | head -3', 'echo a | tee copy; cat copy',
  "printf 'a\\nb\\n' | xargs echo", 'echo $#; set -- p q; echo $# $2', 'v="a b"; for w in $v; do echo $w; done; for w in "$v"; do echo $w; done', 'echo a#b # comment',
  'gzip -c /dev/null | gunzip | wc -c', 'echo hi | gzip | gunzip', 'echo tarred > t; tar -cf a.tar t; rm t; tar -xf a.tar; cat t', 'command -v ls >/dev/null && echo found',
  'command -v nosuch || echo absent', 'nosuch; echo $?', 'nosuch a b', 'echo x > /dev/null; echo $?', 'uname -s', 'echo "unclosed', 'echo )', 'if true; then',
  'cd nowhere 2>/dev/null || echo could-not', 'x=$(false); echo $?', 'echo ~ | wc -l', 'trap "" INT; echo trapped',
  'trap - INT TERM; echo untrapped', 'printf "a\\n" | { read v; echo "$v"; }', 'echo one | /bin/cat', '/bin/echo by path', 'for do', 'cat <<X | tr a b\naaa\nX',
  // Background jobs.
  'sleep 0.05 && echo late & echo early; wait', 'echo a > ja & echo b > jb & wait; cat ja jb', 'false & wait $!; echo $?', 'sh -c "exit 5" & p=$!; wait $p; echo $?',
  'true & wait %1; echo $?', 'wait 999999; echo $?', 'wait; echo $?', 'sleep 5 & p=$!; kill $p; wait $p; echo $?',
  'sleep 5 & kill -s TERM $!; wait $!; echo $?', 'sleep 5 & kill -9 $!; wait $!; echo $?', 'sleep 5 & kill -0 $! && echo alive; kill $!', 'kill 999999; echo $?',
  '(sleep 0.05; echo after) & echo before', 'x=1; { echo job $x; } & x=2; wait; echo $x', 'f() { echo "in f $1"; }; f a & wait', 'sleep 0.2 > q & echo done',
  'for i in 1 2; do (sleep 0.$((i*3)); echo $i) & done; wait; echo end', 'echo from-job & wait; echo from-line', 'true & test -n "$!" && echo has-pid',
  'sleep 0.1 & jobs; wait; jobs', 'x=$(echo in & wait); echo "[$x]"', 'printf "echo \\$1 \\$#\\nsleep 0.01 & wait\\n" > s.sh; sh s.sh a b', 'sh nothing.sh', 'echo "echo piped" | sh',
  'f() { g; }; g() { echo deep; }; f & wait', 'set -- a b; echo $1 & wait', 'yes | head -c 6', 'yes | head -n 100000 | wc -l', '{ echo a; echo b; } | cat | head -n 1',
  // trap.
  'trap "echo bye" EXIT; echo hi', 'x=1; trap "echo x=\\$x" EXIT; x=2; exit 4', 'trap "echo bye" EXIT; false', 'trap "exit 7" EXIT; echo a', 'set -e; trap "echo failed \\$?" EXIT; false; echo never',
  'trap "echo got" TERM; kill $$; echo after', 'trap "echo int; exit 3" INT; kill -INT $$; echo never', 'kill $$; echo never', 'trap "echo bye" EXIT; trap - EXIT; echo none',
  'trap "echo end" 0; trap "" INT; kill -s INT $$; echo still', 'trap "echo bye" BOGUS; echo $?',
  // Pipelines whose left side does not end.
  'while true; do echo x; done | head -n 3', 'i=0; while true; do i=$((i+1)); echo $i; done | grep 1 | head -n 4', 'yes | head -1', 'yes go | grep go | head -n 2',
  'yes | sed s/y/n/ | head -n 2', 'i=0; while [ $i -lt 5 ]; do i=$((i+1)); echo $i; done | sort -r', 'sh -c "echo a; echo b" | tr a-z A-Z', 'sh -c "echo a; echo b" | grep -q a && echo yes',
  'sh -c "echo a >&2; echo b" 2>&1 | cat', 'sh -c "exit 3" | cat; echo $?', 'echo z | sh -c "cat" | cat',
  // Statuses sh gives.
  // What a command run by a utility writes goes where the utility's own output goes.
  'echo hi > f; find . -name f -exec cat {} \\; > out; wc -c < out', 'echo hi > f; echo f | xargs cat > out; wc -c < out', 'echo hi > f; timeout 5 cat f > out; wc -c < out',
  'echo hi > f; echo "cat f" > s.sh; sh s.sh > out; wc -c < out', 'echo hi > f; x=$(sh -c "cat f"); echo "[$x]"', 'echo hi > f; find . -name f -exec /bin/cat {} \\; | wc -l',
  'echo hi > f; x=$(find . -name f -exec cat {} +); echo "[$x]"', 'echo hi > f; find . -name f -exec cat {} \\; ; echo after',
  // `xargs` splits as GNU's does, since its items are often the files a command removes; `env` sets the one command's environment.
  'touch "a b" a b; ls "a b" | xargs -I {} rm {}; ls', 'printf \'a b\\n  c d  \\n\\n e\\n\' | xargs -I {} echo "[{}]"', 'printf \'a b\\n\' | xargs -I{} echo "<{}>" {}',
  'printf \'a b c d e\\n\' | xargs -n1', 'printf \'a b c d e\\n\' | xargs -n 2 echo x', 'printf \'a b\\0c\\0\\0d\\0\' | xargs -0 -n1 printf \'[%s]\\n\'',
  'printf \'a b:c d:e\' | xargs -d : -n1 printf \'[%s]\\n\'', 'printf \'a b\\nc\\n\' | xargs -d \'\\n\' printf \'[%s]\\n\'', 'printf \'\' | xargs echo hi',
  'printf \'\' | xargs -r echo hi', 'printf \'  \\n\\n\' | xargs -r echo hi', 'printf \'\' | xargs -I {} echo "[{}]"',
  'printf \'"a b" c\\\\ d \'\\\'\'e f\'\\\'\'\\n\' | xargs -n1 printf \'[%s]\\n\'', 'printf \'"a b\\n\' | xargs echo; echo $?', 'printf \'x\\na "b\\n\' | xargs -n1 echo; echo $?',
  'printf \'a\\nb\\nc\\n\' | xargs -L 2', 'printf \'a \\nb\\nc\\n\' | xargs -L 1', 'printf \'a b\\nc\\n\' | xargs -l',
  'printf \'1 2 3\' | xargs -P 2 -n 1 echo | sort', 'printf \'1 2 3\' | xargs -P0 -n1 true; echo $?', 'printf \'a b\' | xargs -t echo',
  'printf \'a b\' | xargs false; echo $?', 'printf \'a b\' | xargs -n1 sh -c \'echo $0; exit 3\'; echo $?', 'printf \'a b\' | xargs -n1 sh -c \'exit 255\'; echo $?',
  'printf \'a\' | xargs nosuch; echo $?', 'printf \'a b c\' | xargs -E b echo', 'printf \'a b c\' | xargs -E b -n1 echo',
  'printf \'é ü\\n\' | xargs -n1 printf \'[%s]\\n\'', 'printf \'a b\' | xargs --max-args=1 echo z', 'printf \'a b\' | xargs --no-run-if-empty --max-args 1 echo',
  'echo "a b" > list; xargs -a list -n1 echo', 'printf \'a b\' | xargs -s 8 echo', 'printf \'a b\' | xargs -Z; echo $?',
  'printf \'a b\' | xargs -n 0; echo $?', 'printf \'a b\' | xargs -i echo "[{}]"', 'printf \'a\\n\' | xargs -I x echo xx x',
  'env A=1 sh -c \'echo $A\'', 'A=0; export A; env A=1 sh -c \'echo $A\'; echo $A', 'env -i B=2 sh -c \'echo "$B:$A"\'',
  'env A=1 printenv A', 'export Q=1; env -u Q sh -c \'echo ${Q-unset}\'', 'env A=1 nosuch; echo $?',
  'env -z; echo $?', 'env --bogus; echo $?', 'mkdir d; env -C d pwd | sed \'s,.*/,,\'',
  'env A=1 B=x=y env | grep \'^[AB]=\' | sort', 'echo in | env A=1 cat', 'env A=1 sh -c \'echo $A\'; echo next',
  'env -u; echo $?',
  // A loop takes its turns between the page's, and `$?` in it stays what it was.
  'i=0; while [ $i -lt 300 ]; do i=$((i+1)); echo $i > /dev/null; done; echo $i', 'false; for i in 1 2; do echo $?; done',
  'i=0; until [ $i -ge 2 ]; do echo $?; i=$((i+1)); done', 'set -e; for i in 1 2; do ! true; echo $?; done; echo end',
  'timeout 1 sh -c \'while :; do :; done\'; echo $?', 'while :; do :; done & sleep 0.2; kill $!; wait $!; echo $?',
  'timeout 1 sh -c \'i=0; while :; do i=$((i+1)); done\'; echo $?', 'for i in 1 2 3; do if [ $i = 2 ]; then continue; fi; echo $i; done',
  // A shell by name takes its options as `sh` and `bash` do.
  'bash -o pipefail -c \'false|true; echo $?\'', 'bash -eu -c \'echo $UNSETX; echo no\' 2>/dev/null; echo $?', 'printf \'false\\necho after\\n\' > x.sh; bash --noprofile --norc x.sh',
  'printf \'false\\necho after\\n\' > x.sh; bash -e x.sh; echo $?', 'printf \'echo "$1 $2"\\n\' > x.sh; sh -e x.sh a b', 'printf \'echo "$0 $1"\\n\' > x.sh; bash -l x.sh -e',
  'sh -c; echo $?', 'bash -c; echo $?', 'sh --bogus -c true; echo $?',
  'sh -z -c true; echo $?', 'printf \'echo $2\\n\' | sh -s a b', 'printf \'echo in\\n\' | bash --norc',
  'echo \'echo $-\' | sh -e | grep -c e', 'bash -o errexit -c \'false; echo no\'; echo $?', 'sh -c -e \'false; echo no\'; echo $?',
  'sh -ec \'echo "$0 $1"\' name one', 'env A=1 sh -c \'echo $A\'; echo next', 'sh -x -c \'echo a\'',
  'bash --norc -eu -o pipefail -c \'false|true; echo no\'; echo $?',
  // `for x; do` keeps each argument whole, and `exec` ends the shell with the command's status.
  'set -- "a b" c; for x; do echo "<$x>"; done', 'f() { for x; do echo "<$x>"; done; }; f "d e" f ""', 'set --; for x; do echo never; done; echo end',
  'for x in; do echo never; done; echo end', 'exec echo a; echo b', 'if true; then exec echo A; fi; exec echo B',
  'exec sh -c \'exit 3\'; echo never', '(exec echo sub); echo after', 'x=$(exec echo in; echo no); echo "[$x]"',
  'f() { exec echo in-f; echo no; }; f; echo no', 'set -- echo hi there; exec "$@"; echo never', 'A=1 exec sh -c \'echo $A\'; echo never',
  'exec echo out > o; echo never', 'trap \'echo bye\' EXIT; exec echo gone', 'trap \'echo bye\' EXIT; (exec true); echo still',
  'false || exec false; echo never', 'set -- sh -c \'echo z\'; exec "$@"', 'set -- printf "%s|" a b; exec "$@"',
  // A utility refuses an option it does not have, in GNU's words and status.
  'printf \'a\\n\' > f; sed -i.bak s/a/b/ f; cat f f.bak', 'printf \'a\\n\' > f; sed --in-place=.orig s/a/b/ f; cat f f.orig', 'printf \'a\\n\' > f; sed -n -i.o -e p -e p f; cat f f.o',
  'mkdir -p s/t o; echo x > s/t/u; tar -cf t.tar s; tar -xf t.tar -C o --strip-components=1; ls -R o', 'mkdir s o; echo x > s/a; echo y > s/b; tar -cf t.tar s; tar -xf t.tar -C o --exclude=b; ls -R o', 'mkdir s; echo x > s/a; tar -czf t.tgz s; tar -xzOf t.tgz',
  'mkdir s; echo x > s/a; tar --create --file=t.tar s; tar --list --file t.tar', 'tar --bogus; echo $?', 'ls --bogus; echo $?',
  'ls -% 2>/dev/null; echo $?', 'grep -% a </dev/null 2>/dev/null; echo $?', 'sort --bogus </dev/null 2>/dev/null; echo $?',
  'diff --bogus </dev/null 2>/dev/null; echo $?', 'env --bogus 2>/dev/null; echo $?', 'timeout --bogus 2>/dev/null; echo $?',
  'chmod --bogus 2>/dev/null; echo $?', 'echo x > f; chmod -w f; echo $?; chmod +w f', 'printf --bogus 2>/dev/null; echo $?',
  'printf -x 2>/dev/null; echo $?', 'pwd -x 2>/dev/null; echo $?', 'printenv --bogus 2>/dev/null; echo $?',
  'sleep -x 2>/dev/null; echo $?', 'seq -x 3 2>/dev/null; echo $?', 'seq -1 1',
  'seq -s , 3; seq -w 8 10', 'tac -x 2>/dev/null; echo $?', 'whoami -x 2>/dev/null; echo $?',
  'basename -s .c a.c; basename -a x/y z',
  // `sh`'s `echo` is dash's.
  'echo "a\\nb"; echo \'x\\ty\'; echo -e z', 'echo -n \'a\\tb\'; echo; echo \'cut\\chere\'; echo after', 'echo \'\\0101\' \'\\\\\' \'\\q\'',
  'bash -c \'echo "a\\nb"; echo -e "c\\td"\'', '/bin/echo \'a\\nb\'', 'nohup echo hi; nice echo there; nice -n 5 sh -c \'echo $0\'',
  // `exec` with redirections alone moves the shell's own output and input for what follows.
  'exec >> o; echo a; ls; echo b', 'printf \'x\\ny\\n\' > i; exec < i; read a; echo "got $a"; cat', 'x=1; exec > o; x=2; echo $x',
  'set -e; exec > o; echo before; false; echo never', 'exec > o; exit 3', 'if true; then exec > o; echo in; fi',
  'exec > o',
  'mkdir d; rmdir d; ls', 'mkdir d; touch d/a; rmdir d 2>/dev/null; echo $?; ls d', 'mkdir d; rm d 2>/dev/null; echo $?', 'mkdir -p a/b; rmdir -p a/b; ls',
  // Loops in text run later take turns too, readers share one input, output lands as written, and the utilities print as GNU's.
  'timeout 1 sh -c \'eval "while :; do :; done"\'; echo $?', 'timeout 1 sh -c \'c="while :; do :; done"; eval "$c"\'; echo $?',
  'echo \'while :; do :; done\' > s.sh; timeout 1 sh -c \'. ./s.sh\'; echo $?', 'echo \'for x in a b; do echo $x $1; done; return 3\' > s.sh; . ./s.sh; echo $?',
  'x=1; eval \'x=2\'; echo $x; false; eval \'echo $?\'', 'c=\'for i in 1 2; do echo $i; done\'; eval "$c"; eval \'for x in "a b"; do echo "$x"; done\'',
  'exec > o; for i in 1 2; do echo $i; cat o >&2; done', 'exec > o; echo one; if true; then echo two; fi; { echo three; }',
  'exec > o; echo a; exec > p; echo b', 'grep -% a 2>/dev/null; echo $?',
  'awk \'BEGIN { print "x" }\'', 'env A=1 sh -c \'echo $A\'; export B=2; env -i A=1 env; env -i A=1 sh -c \'echo "$A $B"\'',
  'printf \'a\\nb\\n\' > f; { cat; cat; } < f', 'printf \'a\\nb\\n\' > f; { head -1; cat; } < f',
  'printf \'a\\nb\\n\' > f; { head -n 1; echo -; head -n 1; } < f', 'printf \'a\\nb\\n\' > f; { read x; cat; echo "$x"; cat; } < f',
  'printf \'a\\nb\\n\' > f; { wc -l; wc -l; } < f', 'printf \'a\\nb\\nc\\n\' > f; { head -c 2; cat; } < f',
  'printf \'a\\nb\\n\' > f; { grep a; cat; } < f', 'printf \'a\\nb\\n\' > f; { cat f; cat; } < f',
  'printf \'a\\nb\\n\' > f; { echo hi; cat; cat; } < f', 'printf \'a\\nb\\n\' > f; f() { head -1; }; { f; f; f; } < f',
  'printf \'a\\nb\\n\' > f; exec < f; head -1; cat; cat', 'printf \'a\\nb\\n\' | { cat; cat; }',
  'printf \'a\\nb\\n\' > f; while read l; do echo $l; cat; done < f', 'printf \'a\\nb\\n\' > f; cat < f; cat < f',
  'mkdir d; ln d h; echo $?', 'echo x > /nodir/f; echo $?',
  // Quoted text is data wherever it sits in a word: inside braces, inside `name[`, in an array given to `declare`.
  'bash -c \'printf \'\\\'\'<%s>\\n\'\\\'\' {\'\\\'\'a,b\'\\\'\'} {\'\\\'\'a,$(touch made)\'\\\'\'} {x,\'\\\'\'}$(touch made)\'\\\'\'}; ls\'',
  'bash -c \'printf \'\\\'\'<%s>\\n\'\\\'\' {a,b}\'\\\'\';touch made\'\\\'\' {a,b}" && touch made"; ls\'',
  'bash -c \'printf \'\\\'\'<%s>\\n\'\\\'\' {a,b}\\;x {\'\\\'\'a b\'\\\'\',c} x{\'\\\'\'1..2\'\\\'\'} {a}\'\\\'\';touch made\'\\\'\'; ls\'',
  'bash -c \'printf \'\\\'\'<%s>\\n\'\\\'\' tag[\'\\\'\'];touch made #\'\\\'\'] n[\'\\\'\'a ]; touch made \'\\\'\']; ls\'',
  'bash -c \'printf \'\\\'\'<%s>\\n\'\\\'\' tag[\'\\\'\'$(touch made)\'\\\'\'] tag[\'\\\'\'a b\'\\\'\'] x*\'\\\'\'c d\'\\\'\' y?"e f"; ls\'',
  'bash -c \'declare a=("\\$(touch made)" \'\\\'\'x y\'\\\'\'); printf \'\\\'\'<%s>\\n\'\\\'\' "${a[@]}"; ls\'',
  'bash -c \'f() { local a=(\'\\\'\'"$(touch made)"\'\\\'\' \'\\\'\'`touch made`\'\\\'\' e\\ f); printf \'\\\'\'<%s>\\n\'\\\'\' "${a[@]}"; }; f; ls\'',
  'bash -c \'declare -a a=(one # not an element\n  two "three four"); printf \'\\\'\'<%s>\\n\'\\\'\' "${a[@]}"\'',
  'bash -c \'readonly a=("x\\"; touch made; \\"y" \'\\\'\'$(touch made)\'\\\'\'); printf \'\\\'\'<%s>\\n\'\\\'\' "${a[@]}"; ls\'',
  'bash -c \'declare -A m=([k]=\'\\\'\'$(touch made)\'\\\'\'); echo "${m[k]}"; ls\'',
  'bash -c \'echo {1..3} {a,b}{c,d} x{p,q}y; echo a{b,c}"d e"\'',
  'bash -c \'[[ ") ; touch made" == @(") ; touch made"|b) ]]; echo $?; [[ xa == x+(a|b) ]]; echo $?; ls\'',
  // A shell asked to check a script's syntax runs none of it.
  'sh -n -c "echo ran; touch made"; echo $?; ls', 'echo "echo ran > f" > s.sh; sh -n s.sh; echo $?; ls', 'echo "touch made" | sh -n; echo $?; ls',
  'sh -o noexec -c "touch made"; echo $?; ls', 'bash -n -c \'x=$(touch made); if true; then touch too; fi\'; echo $?; ls', 'sh -en -c "trap \'touch made\' EXIT"; echo $?; ls',
  'sh -n -c "if true; then" 2>/dev/null; echo $?',
  'mkdir d; echo x > d; echo $?', 'printf \'x\\n\' > f; grep -r x .',
  'mkdir d; echo x > d/f; grep -rn x .', 'mkdir d; echo x > d/f; grep -rl x ./d',
  'printf \'a\\n\' > f; od -A x -t x1 f', 'printf \'a\\n\' > f; od -Ax -c f',
  'printf \'a\\n\' > f; od -A n -t x1 f', 'touch -d \'2020-01-02 03:04:05\' f; date -r f +%Y-%m-%d',
  'date -u -d @0 +%Y', 'printf \'b 2\\na 1\\na 1\\n\' > f; md5sum -b f',
  'printf \'b 2\\na 1\\na 1\\n\' > f; gzip -v -c f >/dev/null', 'env -i A=1 sh -c \'echo "$A"; env\' | grep -c .',
  '{ ls nothing; echo k; } 2>&1 | wc -l', 'exec 2>&1; echo a >&2; echo done',
  'mkdir d; ln d h 2>&1; echo $?',
  'cd nowhere; echo $?', 'cd nowhere', 'set -e; cd nowhere; echo never', 'cat < nothing; echo $?', 'echo a |', 'echo a &&', 'echo a a | tr " " "\n" | uniq -c',
  // A filter given no input answers the tool's own status.
  'while false; do :; done | tr a-z A-Z; echo $?', "while false; do :; done | sed 's/a/b/'; echo $?", 'while false; do :; done | cut -d: -f1; echo $?',
  'while false; do :; done | grep x; echo $?', 'set -e; while false; do :; done | cut -c1; echo after',
  // A job and a pipeline keep the options and the separators the script set.
  "set -f; touch f1; x='*'; echo $x & wait", 'set -u; { echo $nothing; echo never; } 2>/dev/null & wait $!; test $? -ne 0; echo $?',
  'echo a > f; set -C; { echo b > f; } 2>/dev/null & wait; cat f', 'IFS=:; v=a:b; { for i in $v; do echo $i; done; } & wait',
  "set -f; touch f1; x='*'; while false; do :; done | { echo $x; }", 'IFS=:; v=a:b; while false; do :; done | { set -- $v; echo $#; }'
]

/** `ln` never costs the file it is given. A link is kept apart from the folder's plain files here, so these compare what the line says and reads. */
const LINK_LINES = [
  'echo keep > a; ln -sf a a; echo $?; cat a', 'echo keep > a; ln -sf ./a a; echo $?; cat a', 'echo keep > a; ln -f a a; echo $?; cat a', 'echo keep > a; ln -f a; echo $?; cat a',
  'echo keep > a; mkdir d; ln -f a d; ln -f d/a d; echo $?; cat d/a a', 'echo keep > a; ln -s a e; ln -sf e a; echo $?; cat a', 'echo keep > a; ln a h; ln -f a h; echo $?; cat a h; ls',
  'echo new > n; echo old > o; ln -sfv n o; echo $?; cat o; ls', 'echo new > n; echo old > o; ln -fv n o; echo $?; cat o; ls', 'echo keep > a; mkdir d; ln -sf ../a d; echo $?; cat d/a',
  'echo keep > a; mkdir d d/a; ln -sf a d; echo $?; cat a', 'echo keep > a; mkdir d; ln -s d l; ln -sfn a l; echo $?; cat l',
]

/** Whether this machine's tools are GNU coreutils, whose words the shell answers: some Linux systems ship a rewrite that words its errors otherwise. */
const GNU = /GNU coreutils/.test(spawnSync('ls', ['--version'], { encoding: 'utf8' }).stdout)
const GNU_WORDS = new Set(['env --bogus; echo $?', 'env -u; echo $?', 'env -z; echo $?', 'env A=1 nosuch; echo $?', 'ls --bogus; echo $?'])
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
  // The stand-in disk keeps a folder of its own at the root.
  return readdirSync(join(root, at)).filter((name) => !name.startsWith('.orivon')).sort().flatMap((name) => {
    const path = at === '' ? name : `${at}/${name}`
    return statSync(join(root, path)).isDirectory() ? [`${path}/`, ...files(root, path)] : [`${path}=${readFileSync(join(root, path)).toString('base64')}`]
  })
}

function shim (line: string): Promise<{ stdout: string, stderr: string, code: number }> {
  return new Promise((done) => {
    exec(line, { cwd: '/orivon/app/w', env: { PATH: '/usr/bin:/bin' } }, (error, stdout, stderr) => { done({ stdout: String(stdout), stderr: String(stderr), code: error?.signal != null ? ended(error.signal) : Number(error?.code ?? 0) }) })
  })
}

/** A sandbox where this computer has `bwrap`: the line can write only in its own folder, and reaches no network. */
const SANDBOX = spawnSync('bwrap', ['--ro-bind', '/', '/', '--', 'true']).status === 0

function realShell (line: string, folder: string): { stdout: string, stderr: string, status: number | null } {
  const cwd = join(folder, 'w')
  const [command, args] = SANDBOX
    ? ['bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--bind', folder, folder, '--unshare-net', '--chdir', cwd, '/bin/sh', '-c', line]]
    : ['/bin/sh', ['-c', line]]
  const ran = spawnSync(command, args, { cwd, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  return { stdout: ran.stdout, stderr: ran.stderr, status: ran.signal === null ? ran.status : ended(ran.signal) }
}

/** The status a shell gives a command a signal ended, which is also what `bwrap` answers for one. */
const ended = (signal: string): number => 128 + (constants.signals[signal as NodeJS.Signals] ?? 0)

/** What `wait` says of a job a signal ended. `dash` says it on most runs and not on all, so its silence is allowed there. */
const NOTICES: Record<string, string> = {
  'sleep 5 & p=$!; kill $p; wait $p; echo $?': 'Terminated\n',
  'sleep 5 & kill -s TERM $!; wait $!; echo $?': 'Terminated\n',
  'sleep 5 & kill -9 $!; wait $!; echo $?': 'Killed\n'
}

describe('exec beside /bin/sh', () => {
  it('reads what the caller writes to the child', { timeout: 60_000 }, async () => {
    const written = await new Promise<string>((done) => {
      const child = exec('cat | tr a-z A-Z', (_error, stdout) => { done(String(stdout)) })
      child.stdin?.end('abc\n')
    })
    expect(written).toBe('ABC\n')
  })

  it('gives the page its turn in a loop of builtins, so `timeout` and `kill()` end it', { timeout: 60_000 }, async () => {
    let turns = 0
    const clock = setInterval(() => { turns++ }, 20)
    const ended = async (start: (done: (error: unknown) => void) => void): Promise<unknown> => await new Promise((done) => { start(done) })
    const timedOut = await ended((done) => { exec('cd w; while :; do :; done', { timeout: 500 }, done) }) as { killed: boolean, signal: string }
    const killed = await ended((done) => {
      const child = exec('i=0; while :; do i=$((i+1)); done', done)
      setTimeout(() => { child.kill() }, 300)
    }) as { signal: string }
    clearInterval(clock)
    expect([timedOut.killed, timedOut.signal, killed.signal]).toEqual([true, 'SIGTERM', 'SIGTERM'])
    expect(turns).toBeGreaterThan(10)
  })

  it('runs `options.shell` only where it is a shell, and fails as Node does where it is another program', { timeout: 60_000 }, async () => {
    const ran = async (shell: string): Promise<unknown> => await new Promise((done) => {
      exec('echo hi', { shell }, (error, stdout) => { done(error === null ? String(stdout) : (error as { code?: unknown }).code) })
    })
    expect(await Promise.all(['/bin/bash', 'sh', '/usr/bin/python3', '/nonexistent/sh'].map(ran))).toEqual(['hi\n', 'hi\n', 'ENOENT', 'ENOENT'])
  })

  it('gives a shell the input its `-s` or bare form reads', { timeout: 60_000 }, async () => {
    const written = await new Promise<string>((done) => {
      const child = exec('sh -e', (_error, stdout) => { done(String(stdout)) })
      child.stdin?.end('echo read\nfalse\necho no\n')
    })
    expect(written).toBe('read\n')
  })

  it('unpacks a link in an archive as a link', { timeout: 60_000 }, async () => {
    symlinkSync('target', join(folder, 'link'))
    writeFileSync(join(disk.root, 'w', 't.tar'), spawnSync('tar', ['-cf', '-', '-C', folder, 'link']).stdout)
    expect(await shim('tar -xf t.tar && readlink link')).toEqual({ stdout: 'target\n', stderr: '', code: 0 })
  })

  it('unpacks a second name GNU tar stored as a link with the content of the first, and says when it cannot', { timeout: 60_000 }, async () => {
    mkdirSync(join(folder, 'in', 'top'), { recursive: true })
    writeFileSync(join(folder, 'in', 'top', 'a.txt'), 'hello\n')
    linkSync(join(folder, 'in', 'top', 'a.txt'), join(folder, 'in', 'top', 'b.txt'))
    writeFileSync(join(disk.root, 'w', 't.tar'), spawnSync('tar', ['-cf', '-', '-C', join(folder, 'in'), 'top/a.txt', 'top/b.txt']).stdout)
    expect(await shim('tar -xf t.tar && cat top/a.txt top/b.txt && mkdir o && tar -xf t.tar -C o --strip-components=1 && cat o/a.txt o/b.txt')).toEqual({ stdout: 'hello\n'.repeat(4), stderr: '', code: 0 })
    const alone = await shim('mkdir p && tar -xf t.tar -C p top/b.txt')
    expect(alone.stderr).toContain("tar: top/b.txt: Cannot hard link to 'top/a.txt': No such file or directory\n")
    expect(alone.code).toBe(2)
  })

  it('makes a hard link that reads as its file', { timeout: 60_000 }, async () => {
    writeFileSync(join(disk.root, 'w', 'f'), 'a')
    expect(await shim('ln f h && cat h')).toEqual({ stdout: 'a', stderr: '', code: 0 })
  })

  it('answers a command that fails on its options without waiting for input', { timeout: 60_000 }, async () => {
    const ran = await Promise.all(['grep -% a', 'sort --bogus', 'head -Z'].map(async (line) => (await shim(line)).code))
    expect(ran).toEqual([2, 2, 1])
  })

  it.runIf(GNU).each(LINK_LINES)('%j', { timeout: 60_000 }, async (line) => {
    const node = realShell(line, folder)
    expect(await shim(line), line).toEqual({ stdout: node.stdout, stderr: node.stderr, code: node.status ?? 0 })
  })

  it.each(LINES)('%j', { timeout: 60_000 }, async (line) => {
    const node = realShell(line, folder)
    const ours = await shim(line)
    const notice = NOTICES[line]
    if (notice !== undefined) expect(['', notice]).toContain(node.stderr)
    const expected = { stdout: node.stdout, stderr: notice ?? node.stderr, code: node.status ?? 0 }
    if (OWN_WORDS.has(line) || (!GNU && GNU_WORDS.has(line))) expect({ ...ours, stderr: '' }).toEqual({ ...expected, stderr: '' })
    else expect(ours, line).toEqual(expected)
    // tar archives carry times, so they are compared by name alone.
    const listed = (entries: string[]): string[] => entries.map((entry) => entry.replace(/^(.*\.(?:tar|tgz))=.*$/, '$1'))
    expect(listed(files(disk.root))).toEqual(listed(files(folder)))
  })
})
