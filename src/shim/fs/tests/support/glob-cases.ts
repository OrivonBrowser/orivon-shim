// The cases of Node 24.11.1's own test of `fs.glob` (test/parallel/test-fs-glob.mjs): each pattern, run from `fixtures/` (the
// tree glob.test.ts makes: `a/` with its files and a link, and `abs/` beside it), and the paths Node answers. The absolute
// patterns name the app's root, `/orivon/app`, where Node's test names its temporary folder.

/** Pattern and the paths Node answers. */
export const PATTERNS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['a/c/d/*/b', ['a/c/d/c/b']],
  ['a//c//d//*//b', ['a/c/d/c/b']],
  ['a/*/d/*/b', ['a/c/d/c/b']],
  ['a/*/+(c|g)/./d', ['a/b/c/d']],
  ['a/**/[cg]/../[cg]', ['a/abcdef/g', 'a/abcfed/g', 'a/b/c', 'a/c', 'a/c/d/c', 'a/symlink/a/b/c']],
  ['a/{b,c,d,e,f}/**/g', []],
  ['a/b/**', ['a/b', 'a/b/c', 'a/b/c/d']],
  ['a/{b/**,b/c}', ['a/b', 'a/b/c', 'a/b/c/d']],
  ['./**/g', ['a/abcdef/g', 'a/abcfed/g']],
  ['a/abc{fed,def}/g/h', ['a/abcdef/g/h', 'a/abcfed/g/h']],
  ['a/abc{fed/g,def}/**/', ['a/abcdef', 'a/abcdef/g', 'a/abcfed/g']],
  ['a/abc{fed/g,def}/**///**/', ['a/abcdef', 'a/abcdef/g', 'a/abcfed/g']],
  ['**/a', ['a', 'a/symlink/a']],
  ['**/a/**', ['a', 'a/abcdef', 'a/abcdef/g', 'a/abcdef/g/h', 'a/abcfed', 'a/abcfed/g', 'a/abcfed/g/h', 'a/b', 'a/b/c', 'a/b/c/d', 'a/bc', 'a/bc/e', 'a/bc/e/f', 'a/c', 'a/c/d', 'a/c/d/c', 'a/c/d/c/b', 'a/cb', 'a/cb/e', 'a/cb/e/f', 'a/symlink', 'a/symlink/a', 'a/symlink/a/b', 'a/symlink/a/b/c', 'a/x', 'a/z']],
  ['./**/a', ['a', 'a/symlink/a', 'a/symlink/a/b/c/a']],
  ['./**/a/**/', ['a', 'a/abcdef', 'a/abcdef/g', 'a/abcfed', 'a/abcfed/g', 'a/b', 'a/b/c', 'a/bc', 'a/bc/e', 'a/c', 'a/c/d', 'a/c/d/c', 'a/cb', 'a/cb/e', 'a/symlink', 'a/symlink/a', 'a/symlink/a/b', 'a/symlink/a/b/c', 'a/symlink/a/b/c/a', 'a/symlink/a/b/c/a/b', 'a/symlink/a/b/c/a/b/c', 'a/x', 'a/z']],
  ['./**/a/**', ['a', 'a/abcdef', 'a/abcdef/g', 'a/abcdef/g/h', 'a/abcfed', 'a/abcfed/g', 'a/abcfed/g/h', 'a/b', 'a/b/c', 'a/b/c/d', 'a/bc', 'a/bc/e', 'a/bc/e/f', 'a/c', 'a/c/d', 'a/c/d/c', 'a/c/d/c/b', 'a/cb', 'a/cb/e', 'a/cb/e/f', 'a/symlink', 'a/symlink/a', 'a/symlink/a/b', 'a/symlink/a/b/c', 'a/symlink/a/b/c/a', 'a/symlink/a/b/c/a/b', 'a/symlink/a/b/c/a/b/c', 'a/x', 'a/z']],
  ['./**/a/**/a/**/', ['a/symlink/a', 'a/symlink/a/b', 'a/symlink/a/b/c', 'a/symlink/a/b/c/a', 'a/symlink/a/b/c/a/b', 'a/symlink/a/b/c/a/b/c', 'a/symlink/a/b/c/a/b/c/a', 'a/symlink/a/b/c/a/b/c/a/b', 'a/symlink/a/b/c/a/b/c/a/b/c']],
  ['+(a|b|c)/a{/,bc*}/**', ['a/abcdef', 'a/abcdef/g', 'a/abcdef/g/h', 'a/abcfed', 'a/abcfed/g', 'a/abcfed/g/h']],
  ['*/*/*/f', ['a/bc/e/f', 'a/cb/e/f']],
  ['./**/f', ['a/bc/e/f', 'a/cb/e/f']],
  ['a/symlink/a/b/c/a/b/c/a/b/c//a/b/c////a/b/c/**/b/c/**', ['a/symlink/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c', 'a/symlink/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a', 'a/symlink/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a/b', 'a/symlink/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c/a/b/c']],
  ['{./*/*,/orivon/app/abs/*}', ['/orivon/app/abs/asdf', '/orivon/app/abs/bar', '/orivon/app/abs/baz', '/orivon/app/abs/foo', '/orivon/app/abs/quux', '/orivon/app/abs/qwer', '/orivon/app/abs/rewq', 'a/abcdef', 'a/abcfed', 'a/b', 'a/bc', 'a/c', 'a/cb', 'a/symlink', 'a/x', 'a/z']],
  ['{/orivon/app/abs/*,*}', ['/orivon/app/abs/asdf', '/orivon/app/abs/bar', '/orivon/app/abs/baz', '/orivon/app/abs/foo', '/orivon/app/abs/quux', '/orivon/app/abs/qwer', '/orivon/app/abs/rewq', 'a']],
  ['a/!(symlink)/**', ['a/abcdef', 'a/abcdef/g', 'a/abcdef/g/h', 'a/abcfed', 'a/abcfed/g', 'a/abcfed/g/h', 'a/b', 'a/b/c', 'a/b/c/d', 'a/bc', 'a/bc/e', 'a/bc/e/f', 'a/c', 'a/c/d', 'a/c/d/c', 'a/c/d/c/b', 'a/cb', 'a/cb/e', 'a/cb/e/f', 'a/x', 'a/z']],
  ['a/symlink/a/**/*', ['a/symlink/a/b', 'a/symlink/a/b/c', 'a/symlink/a/b/c/a']],
  ['a/!(symlink)/**/..', ['a', 'a/abcdef', 'a/abcfed', 'a/b', 'a/bc', 'a/c', 'a/c/d', 'a/cb']],
  ['a/!(symlink)/**/../', ['a', 'a/abcdef', 'a/abcfed', 'a/b', 'a/bc', 'a/c', 'a/c/d', 'a/cb']],
  ['a/!(symlink)/**/../*', ['a/abcdef', 'a/abcdef/g', 'a/abcfed', 'a/abcfed/g', 'a/b', 'a/b/c', 'a/bc', 'a/bc/e', 'a/c', 'a/c/d', 'a/c/d/c', 'a/cb', 'a/cb/e', 'a/symlink', 'a/x', 'a/z']],
  ['a/!(symlink)/**/../*/*', ['a/abcdef/g', 'a/abcdef/g/h', 'a/abcfed/g', 'a/abcfed/g/h', 'a/b/c', 'a/b/c/d', 'a/bc/e', 'a/bc/e/f', 'a/c/d', 'a/c/d/c', 'a/c/d/c/b', 'a/cb/e', 'a/cb/e/f', 'a/symlink/a']]
]

/** Pattern (or patterns), what to leave out (patterns, or a function that says yes to all), and the paths that remain. */
export const EXCLUDED: ReadonlyArray<readonly [string | readonly string[], ((value: unknown) => boolean) | readonly string[], readonly string[]]> = [
  ['a/{b,c}*', ['a/*c'], ['a/b', 'a/cb']],
  ['a/{a,b,c}*', ['a/*bc*', 'a/cb'], ['a/b', 'a/c']],
  ['a/**/[cg]', ['**/c'], ['a/abcdef/g', 'a/abcfed/g']],
  ['a/**/[cg]', ['./**/c'], ['a/abcdef/g', 'a/abcfed/g']],
  ['a/**/[cg]', ['a/**/[cg]/../c'], ['a/abcdef/g', 'a/abcfed/g']],
  ['a/*/+(c|g)/*', ['**/./h'], ['a/b/c/d']],
  ['a/**/[cg]/../[cg]', ['a/ab{cde,cfe}*'], ['a/b/c', 'a/c', 'a/c/d/c', 'a/symlink/a/b/c']],
  ['/orivon/app/abs/*', ['/orivon/app/abs/asdf', '/orivon/app/abs/ba*'], ['/orivon/app/abs/foo', '/orivon/app/abs/quux', '/orivon/app/abs/qwer', '/orivon/app/abs/rewq']],
  ['/orivon/app/abs/*', ['/orivon/app/abs/asdf', '**/ba*'], ['/orivon/app/abs/bar', '/orivon/app/abs/baz', '/orivon/app/abs/foo', '/orivon/app/abs/quux', '/orivon/app/abs/qwer', '/orivon/app/abs/rewq']],
  [['/orivon/app/abs/*', 'a/**/[cg]'], ['/orivon/app/abs/*{a,q}*', './a/*{c,b}*/*'], ['/orivon/app/abs/foo', 'a/c', 'a/symlink/a/b/c']],
  ['a/**', () => true, []],
  ['a/**', ['*'], []],
  ['a/**', ['**'], []],
  ['a/**', ['a/**'], []]
]
