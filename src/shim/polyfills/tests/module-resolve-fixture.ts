// One folder tree and the lookups made in it, for the tests that hold the shim's module resolution to Node's:
// the tree is written to a real temporary folder for Node and into the shim's virtual fs for the shim, and both
// answer the same lookups. A path in `FILES` is relative to the tree's root.

export const FILES: Readonly<Record<string, string>> = {
  'package.json': '{ "name": "approot", "version": "0.0.0" }',
  'main.js': 'module.exports = "main"',
  'file.js': 'module.exports = "file"',
  'data.json': '{ "data": true }',
  'addon.node': 'not a real addon',
  'custom.ts': 'module.exports = "custom"',
  'both.js': 'module.exports = "both-js"',
  'both.json': '{ "both": "json" }',
  'only-cjs.cjs': 'module.exports = "only-cjs"',
  'dirnamed.js/index.js': 'module.exports = "dirnamed"',
  'lib/index.js': 'module.exports = "lib-index"',
  'lib/a.js': "module.exports = require('./b')",
  'lib/b.js': 'module.exports = "b"',
  'lib/c.json': '{ "c": 1 }',
  'bom.json': '﻿{ "bom": true }',

  'node_modules/plain/package.json': '{ "name": "plain", "version": "1.2.3", "main": "./lib/entry.js" }',
  'node_modules/plain/lib/entry.js': 'module.exports = "plain"',
  'node_modules/plain/lib/other.js': 'module.exports = "plain-other"',
  'node_modules/plain/extra.js': 'module.exports = "plain-extra"',
  'node_modules/nomain/index.js': 'module.exports = "nomain"',
  'node_modules/nomain/lib.js': 'module.exports = "nomain-lib"',
  'node_modules/badmain/package.json': '{ "name": "badmain", "main": "./missing.js" }',
  'node_modules/badmain/index.js': 'module.exports = "badmain-index"',
  'node_modules/deadmain/package.json': '{ "name": "deadmain", "main": "./nothing.js" }',
  'node_modules/mainnoext/package.json': '{ "main": "./lib/m" }',
  'node_modules/mainnoext/lib/m.js': 'module.exports = "mainnoext"',
  'node_modules/maindir/package.json': '{ "main": "./dist" }',
  'node_modules/maindir/dist/index.js': 'module.exports = "maindir"',
  'node_modules/emptymain/package.json': '{ "name": "emptymain", "main": "" }',
  'node_modules/emptymain/index.js': 'module.exports = "emptymain"',
  'node_modules/numbermain/package.json': '{ "name": "numbermain", "main": 5 }',
  'node_modules/numbermain/index.js': 'module.exports = "numbermain"',

  'node_modules/strexp/package.json': '{ "name": "strexp", "exports": "./entry.js" }',
  'node_modules/strexp/entry.js': 'module.exports = "strexp"',
  'node_modules/strexp/other.js': 'module.exports = "strexp-other"',
  'node_modules/subexp/package.json': JSON.stringify({
    name: 'subexp',
    exports: {
      '.': './main.js',
      './feature': './features/f.js',
      './features/*.js': './features/*.js',
      './pat/*': './patterns/*.js',
      './pat/skip/*': null,
      './internal/*': null,
      './nothing': null,
      './data.json': './data.json',
      './package.json': './package.json',
      './escape': './../outside.js',
      './nodemod': './node_modules/dep.js',
      './bare': 'plain',
      './dir/': './features/'
    }
  }),
  'node_modules/subexp/main.js': 'module.exports = "subexp"',
  'node_modules/subexp/features/f.js': 'module.exports = "feature-f"',
  'node_modules/subexp/features/g.js': 'module.exports = "feature-g"',
  'node_modules/subexp/patterns/p.js': 'module.exports = "pattern-p"',
  'node_modules/subexp/patterns/skip/q.js': 'module.exports = "skip-q"',
  'node_modules/subexp/data.json': '{ "sub": true }',
  'node_modules/subexp/hidden.js': 'module.exports = "hidden"',
  'node_modules/subexp/outside.js': 'module.exports = "outside"',
  'node_modules/subexp/node_modules/dep.js': 'module.exports = "dep"',
  'node_modules/cond/package.json': JSON.stringify({
    name: 'cond',
    exports: {
      '.': { import: './import.js', require: './require.js', default: './default.js' },
      './a': { default: './default.js', require: './require.js' },
      './b': { node: './node.js', require: './require.js' },
      './c': { 'module-sync': './module-sync.js', require: './require.js' },
      './d': { 'node-addons': './addons.js', node: './node.js' },
      './e': { browser: './browser.js' },
      './f': { browser: './browser.js', default: './default.js' },
      './g': { import: { require: './require.js' }, require: { node: './node.js', default: './default.js' } },
      './h': { types: './types.d.ts', worker: './dev.js', production: './prod.js', default: './default.js' },
      './i': { 'module-sync': { import: './import.js', default: './module-sync.js' }, default: './default.js' }
    }
  }),
  'node_modules/cond/import.js': 'module.exports = "import"',
  'node_modules/cond/require.js': 'module.exports = "require"',
  'node_modules/cond/default.js': 'module.exports = "default"',
  'node_modules/cond/node.js': 'module.exports = "node"',
  'node_modules/cond/module-sync.js': 'module.exports = "module-sync"',
  'node_modules/cond/addons.js': 'module.exports = "addons"',
  'node_modules/cond/browser.js': 'module.exports = "browser"',
  'node_modules/cond/dev.js': 'module.exports = "dev"',
  'node_modules/cond/prod.js': 'module.exports = "prod"',
  'node_modules/arrayfb/package.json': JSON.stringify({
    name: 'arrayfb',
    exports: {
      '.': ['./nonexistent-invalid-target', './good.js'],
      './a': ['not-relative', './good.js'],
      './b': [],
      './c': [null, './good.js'],
      './d': [{ browser: './nope.js' }, './good.js'],
      './e': ['/absolute', 'also-bad']
    }
  }),
  'node_modules/arrayfb/good.js': 'module.exports = "good"',
  'node_modules/mixedexp/package.json': '{ "name": "mixedexp", "exports": { ".": "./a.js", "require": "./b.js" } }',
  'node_modules/mixedexp/a.js': 'module.exports = "a"',
  'node_modules/numexp/package.json': '{ "name": "numexp", "exports": { "1": "./a.js", "default": "./a.js" } }',
  'node_modules/numexp/a.js': 'module.exports = "a"',
  'node_modules/numtarget/package.json': '{ "name": "numtarget", "exports": 5 }',
  'node_modules/missingtarget/package.json': '{ "name": "missingtarget", "exports": { ".": "./gone.js", "./x": "./x.js" } }',
  'node_modules/slashexp/package.json': '{ "name": "slashexp", "exports": { "./a/": "./a/", "./b/*": "./b/*", "./c/*/d": "./c/*/d.js" } }',
  'node_modules/slashexp/a/f.js': 'module.exports = "slash-a-f"',
  'node_modules/slashexp/b/f': 'module.exports = "b-f-no-extension"',
  'node_modules/slashexp/c/mid/d.js': 'module.exports = "c-mid-d"',
  'node_modules/@scope/pkg/package.json': '{ "name": "@scope/pkg", "version": "2.0.0", "main": "main.js" }',
  'node_modules/@scope/pkg/main.js': 'module.exports = "scoped"',
  'node_modules/@scope/pkg/deep/file.js': 'module.exports = "scoped-deep"',
  'node_modules/@scope/exp/package.json': '{ "name": "@scope/exp", "exports": { ".": "./i.js", "./sub": "./s.js" } }',
  'node_modules/@scope/exp/i.js': 'module.exports = "scoped-exp"',
  'node_modules/@scope/exp/s.js': 'module.exports = "scoped-exp-sub"',
  'node_modules/%2fenc/package.json': '{}',
  'node_modules/badjson/package.json': '{ not json',
  'node_modules/badjson/index.js': 'module.exports = "badjson"',
  'node_modules/emptyjson/package.json': '',
  'node_modules/emptyjson/index.js': 'module.exports = "emptyjson"',
  'node_modules/arrayjson/package.json': '[]',
  'node_modules/arrayjson/index.js': 'module.exports = "arrayjson"',
  'node_modules/bomjson/package.json': '﻿{ "name": "bomjson", "main": "./b.js" }',
  'node_modules/bomjson/b.js': 'module.exports = "bomjson"',
  'node_modules/x.js': 'module.exports = "x-file-in-node_modules"',
  'node_modules/dirpkg.js/index.js': 'module.exports = "dirpkg"',
  'node_modules/nested-resolve/index.js': "module.exports = require('plain')",

  'nested/deep/er/file.js': 'module.exports = "deep file"',
  'nested/node_modules/plain/index.js': 'module.exports = "nested-plain"',
  'nested/node_modules/innerpkg/index.js': 'module.exports = "innerpkg"',
  'nested/deep/node_modules/mid/index.js': 'module.exports = "mid"',

  'selfpkg/package.json': JSON.stringify({
    name: 'selfpkg',
    exports: { '.': './index.js', './feature': './feature.js', './missing': './missing.js' },
    imports: {
      '#internal': './internal.js',
      '#dep': 'plain',
      '#p/*': './private/*.js',
      '#nope': null,
      '#cond': { require: './cond-require.js', default: './cond-default.js' },
      '#unmatched/*': './unmatched/*.js',
      '#bad': 'relative-no-dot',
      '#url': 'https://example.test/x.js',
      '#deadmain': 'deadmain',
      '#badjson': 'badjson',
      '#nomain': 'nomain',
      '#strexp': 'strexp',
      '#sub': 'subexp/feature',
      '#legacy': 'plain/lib/other.js',
      '#nopkg': 'nonesuch',
      '#badscope': '@scope',
      '#emptymain': 'emptymain',
      '#mainnoext': 'mainnoext',
      '#maindir': 'maindir'
    }
  }),
  'selfpkg/index.js': 'module.exports = "selfpkg"',
  'selfpkg/feature.js': 'module.exports = "selfpkg-feature"',
  'selfpkg/internal.js': 'module.exports = "internal"',
  'selfpkg/private/x.js': 'module.exports = "private-x"',
  'selfpkg/cond-require.js': 'module.exports = "cond-require"',
  'selfpkg/cond-default.js': 'module.exports = "cond-default"',
  'selfpkg/sub/deeper.js': 'module.exports = "deeper"',
  'selfpkg/sub/package.json': '{ "name": "inner-no-exports" }',
  'selfpkg/sub/leaf.js': 'module.exports = "leaf"',
  'selfpkg/node_modules/selfpkg-dep/index.js': 'module.exports = "selfpkg-dep"',
  'noexports/package.json': '{ "name": "noexports" }',
  'noexports/index.js': 'module.exports = "noexports"',
  'node_modules/badpackage/package.json': '{ "name": "badpackage", "exports": ',
  'node_modules/badpackage/index.js': 'module.exports = "badpackage"',
  'selfpkg/lib/deep/x.js': 'module.exports = "selfpkg-deep"',
  'withtype/package.json': '{ "name": "withtype", "type": "module", "main": "m.js" }',
  'withtype/m.js': 'export default 1',
  'withtype/sub/file.js': 'module.exports = "typed-file"',
  'plainfolder/file.txt': 'text'
}

/** A pattern for `node_modules` paths: a folder name that makes the segment counting of `_nodeModulePaths` show. */
export const NODE_MODULE_PATH_CORPUS: readonly string[] = [
  '/', '', '.', '/a', '/a/b', '/a/b/', '/a//b', '/a/./b', '/a/../b', '/node_modules', '/node_modules/', '/a/node_modules', '/a/node_modules/b',
  '/a/node_modules/node_modules', '/node_modules/a/node_modules', '/a/node_modules/b/node_modules/c', '/a/node_modules_x', '/a/xnode_modules',
  '/a/node_modules/', '/a/Node_Modules/b', '/orivon/app', '/orivon/app/lib', '/orivon/app/node_modules/pkg', '/orivon', '//', '///', '/a/b/c/d/e/f',
  'relative/dir', './here', '../up', '/a/b\\c', '/a/.node_modules/b', '/a/node_modules.old/b'
]

export type Lookup =
  | { readonly op: 'resolve', readonly request: string, readonly from: string, readonly options?: { readonly paths?: readonly string[] | string } }
  | { readonly op: 'findPackageJSON', readonly specifier: string, readonly base?: string }

const FROM_MAIN = 'main.js'
const resolve = (request: string, from = FROM_MAIN, options?: { paths?: readonly string[] }): Lookup => ({ op: 'resolve', request, from, ...(options === undefined ? {} : { options }) })
const pkgJson = (specifier: string, base?: string): Lookup => ({ op: 'findPackageJSON', specifier, ...(base === undefined ? {} : { base }) })

export const RESOLVE_CASES: readonly Lookup[] = [
  // files and directories
  resolve('./file'), resolve('./file.js'), resolve('./file.json'), resolve('./data'), resolve('./data.json'), resolve('./addon'), resolve('./addon.node'),
  resolve('./custom'), resolve('./custom.ts'), resolve('./both'), resolve('./both.json'), resolve('./only-cjs'), resolve('./only-cjs.cjs'),
  resolve('./dirnamed'), resolve('./dirnamed.js'), resolve('./dirnamed.js/'), resolve('./lib'), resolve('./lib/'), resolve('./lib/.'), resolve('./lib/..'), resolve('./lib/../file'),
  resolve('.'), resolve('./'), resolve('..', 'lib/a.js'), resolve('../'), resolve('../file', 'lib/a.js'), resolve('./b', 'lib/a.js'), resolve('./c', 'lib/a.js'), resolve('./nope'),
  resolve('./plainfolder'), resolve('./plainfolder/file'), resolve('./plainfolder/file.txt'),
  resolve('/__ROOT__/file'), resolve('/__ROOT__/lib'), resolve('/__ROOT__/nope'), resolve('/__ROOT__/lib/'), resolve('__ROOT__/file'),
  resolve('./bom'), resolve('./file.js/'), resolve('./file/'),
  // builtins and node:
  resolve('fs'), resolve('node:fs'), resolve('path'), resolve('node:path'), resolve('node:nonesuch'), resolve('node:test'), resolve('test'), resolve('fs/promises'),
  resolve('node:fs/promises'), resolve('sys'), resolve('node:sys'), resolve('module'), resolve('node:module'), resolve('wasi'), resolve('node:sqlite'), resolve('sqlite'), resolve('node:sea'),
  // bare names through node_modules
  resolve('plain'), resolve('plain/lib/other'), resolve('plain/lib/other.js'), resolve('plain/extra'), resolve('plain/nope'), resolve('plain/'), resolve('plain/lib'),
  resolve('nomain'), resolve('nomain/lib'), resolve('badmain'), resolve('deadmain'), resolve('mainnoext'), resolve('maindir'), resolve('emptymain'), resolve('numbermain'),
  resolve('x'), resolve('x.js'), resolve('dirpkg.js'), resolve('dirpkg'), resolve('nonesuch'), resolve('nonesuch/sub'), resolve('@scope/pkg'), resolve('@scope/pkg/deep/file'),
  resolve('@scope/exp'), resolve('@scope/exp/sub'), resolve('@scope/exp/other'), resolve('@scope'), resolve('@scope/nope'), resolve('@scope/'),
  resolve('plain', 'nested/deep/er/file.js'), resolve('innerpkg', 'nested/deep/er/file.js'), resolve('mid', 'nested/deep/er/file.js'), resolve('mid', 'nested/file.js'),
  resolve('plain', 'node_modules/plain/lib/entry.js'), resolve('plain', 'node_modules/nested-resolve/index.js'),
  // package.json problems
  resolve('badjson'), resolve('emptyjson'), resolve('arrayjson'), resolve('bomjson'), resolve('badpackage'),
  // exports
  resolve('strexp'), resolve('strexp/other'), resolve('strexp/entry.js'), resolve('subexp'), resolve('subexp/feature'), resolve('subexp/features/f.js'), resolve('subexp/features/g.js'),
  resolve('subexp/features/h.js'), resolve('subexp/features/f'), resolve('subexp/pat/p'), resolve('subexp/pat/skip/q'), resolve('subexp/internal/x'), resolve('subexp/nothing'),
  resolve('subexp/data.json'), resolve('subexp/package.json'), resolve('subexp/hidden'), resolve('subexp/hidden.js'), resolve('subexp/escape'), resolve('subexp/nodemod'),
  resolve('subexp/bare'), resolve('subexp/dir/f.js'), resolve('subexp/features/../hidden.js'), resolve('subexp/features/%2e%2e/hidden.js'), resolve('subexp/features/..%2fhidden.js'),
  resolve('subexp/features//f.js'), resolve('subexp/features/./f.js'), resolve('subexp/features/node_modules/x.js'),
  resolve('cond'), resolve('cond/a'), resolve('cond/b'), resolve('cond/c'), resolve('cond/d'), resolve('cond/e'), resolve('cond/f'), resolve('cond/g'), resolve('cond/h'), resolve('cond/i'),
  resolve('arrayfb'), resolve('arrayfb/a'), resolve('arrayfb/b'), resolve('arrayfb/c'), resolve('arrayfb/d'), resolve('arrayfb/e'),
  resolve('mixedexp'), resolve('numexp'), resolve('numtarget'), resolve('missingtarget'), resolve('missingtarget/x'), resolve('slashexp/a/f.js'), resolve('slashexp/b/f'), resolve('slashexp/c/mid/d'),
  // imports and self-reference
  resolve('#internal', 'selfpkg/index.js'), resolve('#dep', 'selfpkg/index.js'), resolve('#p/x', 'selfpkg/index.js'), resolve('#p/nope', 'selfpkg/index.js'), resolve('#nope', 'selfpkg/index.js'),
  resolve('#cond', 'selfpkg/index.js'), resolve('#unmatched/zzz', 'selfpkg/index.js'), resolve('#bad', 'selfpkg/index.js'), resolve('#url', 'selfpkg/index.js'), resolve('#missing', 'selfpkg/index.js'),
  resolve('#', 'selfpkg/index.js'), resolve('#/x', 'selfpkg/index.js'), resolve('#internal/', 'selfpkg/index.js'), resolve('#internal', 'selfpkg/sub/deeper.js'), resolve('#internal'),
  resolve('#internal', 'noexports/index.js'),
  resolve('#deadmain', 'selfpkg/index.js'), resolve('#badjson', 'selfpkg/index.js'), resolve('#nomain', 'selfpkg/index.js'), resolve('#strexp', 'selfpkg/index.js'), resolve('#sub', 'selfpkg/index.js'),
  resolve('#legacy', 'selfpkg/index.js'), resolve('#nopkg', 'selfpkg/index.js'), resolve('#badscope', 'selfpkg/index.js'), resolve('#emptymain', 'selfpkg/index.js'), resolve('#mainnoext', 'selfpkg/index.js'),
  resolve('#maindir', 'selfpkg/index.js'),
  resolve('selfpkg', 'selfpkg/index.js'), resolve('selfpkg/feature', 'selfpkg/sub/deeper.js'), resolve('selfpkg/feature', 'selfpkg/lib/deep/x.js'), resolve('selfpkg', 'selfpkg/lib/deep/x.js'), resolve('selfpkg/missing', 'selfpkg/index.js'), resolve('selfpkg/nope', 'selfpkg/index.js'),
  resolve('selfpkg', 'selfpkg/sub/leaf.js'), resolve('selfpkg', 'main.js'), resolve('noexports', 'noexports/index.js'), resolve('selfpkg-dep', 'selfpkg/index.js'),
  resolve('withtype/sub/file', 'withtype/m.js'),
  // options.paths
  resolve('plain', FROM_MAIN, { paths: ['/__ROOT__/nested'] }), resolve('innerpkg', FROM_MAIN, { paths: ['/__ROOT__/nested'] }), resolve('plain', FROM_MAIN, { paths: ['/__ROOT__/nested/deep/er', '/__ROOT__'] }),
  resolve('./file', FROM_MAIN, { paths: ['/__ROOT__/lib', '/__ROOT__'] }), resolve('./b', FROM_MAIN, { paths: ['/__ROOT__/lib'] }), resolve('./nope', FROM_MAIN, { paths: ['/__ROOT__/lib'] }),
  resolve('plain', FROM_MAIN, { paths: [] }), resolve('file', FROM_MAIN, { paths: ['/__ROOT__'] }), resolve('/__ROOT__/file', FROM_MAIN, { paths: ['/nowhere'] }), resolve('nonesuch', FROM_MAIN, { paths: ['/__ROOT__/nested'] }),
  resolve('plain', FROM_MAIN, { paths: ['/__ROOT__/nested', '/__ROOT__/nested'] }), resolve('plain', FROM_MAIN, { paths: ['/nowhere/at/all'] }),
  // argument shapes
  resolve(''), resolve(' '), resolve('.\\file'), resolve('..\\x'), resolve('./file\u0000'), resolve('./file?query'), resolve('./file#hash'), resolve('file:///__ROOT__/file.js'), resolve('http://example.test/x.js')
]

export const PACKAGE_JSON_CASES: readonly Lookup[] = [
  pkgJson('./file.js', '/__ROOT__/main.js'), pkgJson('./lib/a.js', '/__ROOT__/main.js'), pkgJson('./lib', '/__ROOT__/main.js'), pkgJson('./lib/', '/__ROOT__/main.js'),
  pkgJson('./nope.js', '/__ROOT__/main.js'), pkgJson('./nope', '/__ROOT__/main.js'), pkgJson('plain', '/__ROOT__/main.js'), pkgJson('plain/lib/other', '/__ROOT__/main.js'),
  pkgJson('nonesuch', '/__ROOT__/main.js'), pkgJson('@scope/pkg', '/__ROOT__/main.js'), pkgJson('@scope/exp/sub', '/__ROOT__/main.js'), pkgJson('@scope', '/__ROOT__/main.js'),
  pkgJson('selfpkg', '/__ROOT__/selfpkg/index.js'), pkgJson('selfpkg', '/__ROOT__/main.js'), pkgJson('selfpkg/feature', '/__ROOT__/selfpkg/sub/deeper.js'),
  pkgJson('noexports', '/__ROOT__/noexports/index.js'), pkgJson('plain', '/__ROOT__/nested/deep/er/file.js'), pkgJson('innerpkg', '/__ROOT__/nested/deep/er/file.js'),
  pkgJson('/__ROOT__/lib/a.js'), pkgJson('/__ROOT__/lib/a.js', '/__ROOT__/main.js'), pkgJson('/__ROOT__/selfpkg/sub/leaf.js', 'data:'), pkgJson('/__ROOT__/nope.js'),
  pkgJson('file:///__ROOT__/lib/a.js'), pkgJson('file:///__ROOT__/lib/a.js', 'file:///__ROOT__/main.js'), pkgJson('file:///__ROOT__/nope.js', 'file:///__ROOT__/main.js'),
  pkgJson('./lib/a.js', 'file:///__ROOT__/main.js'), pkgJson('./lib/a.js', 'file:///__ROOT__/main.js?x=1#y'), pkgJson('../file.js', '/__ROOT__/lib/a.js'), pkgJson('../../nope.js', '/__ROOT__/nested/deep/er/file.js'), pkgJson('./lib/a', '/__ROOT__/main.js'), pkgJson('./nonesuch/x', '/__ROOT__/main.js'), pkgJson('./data', '/__ROOT__/main.js'), pkgJson('./file', '/__ROOT__/main.js'),
  pkgJson('./sub/leaf.js', '/__ROOT__/selfpkg/index.js'), pkgJson('./sub/leaf.js', '/__ROOT__/selfpkg/'), pkgJson('./leaf.js', '/__ROOT__/selfpkg/sub/'), pkgJson('./deeper.js', '/__ROOT__/selfpkg/sub/x'),
  pkgJson('./file.js', 'data:'), pkgJson('./file.js'), pkgJson('plain', 'data:'), pkgJson('https://example.test/x.js', '/__ROOT__/main.js'), pkgJson('data:text/javascript,1', '/__ROOT__/main.js'),
  pkgJson('node:fs', '/__ROOT__/main.js'), pkgJson('fs', '/__ROOT__/main.js'), pkgJson('./file.js', 'https://example.test/a/b.js'), pkgJson('', '/__ROOT__/main.js'), pkgJson('.', '/__ROOT__/lib/a.js'), pkgJson('..', '/__ROOT__/lib/a.js'),
  pkgJson('badjson', '/__ROOT__/main.js'), pkgJson('badpackage', '/__ROOT__/main.js'), pkgJson('./index.js', '/__ROOT__/node_modules/badpackage/x.js'), pkgJson('./m.js', '/__ROOT__/withtype/x.js'), pkgJson('./sub/file.js', '/__ROOT__/withtype/x.js'),
  pkgJson('./x.js', '/__ROOT__/node_modules/plain/index.js'), pkgJson('./lib/entry.js', '/__ROOT__/node_modules/plain/index.js'), pkgJson('/__ROOT__/node_modules/plain/lib/entry.js'),
  pkgJson('.hidden', '/__ROOT__/main.js'), pkgJson('a%2fb', '/__ROOT__/main.js'), pkgJson('a\\b', '/__ROOT__/main.js'), pkgJson('plain/', '/__ROOT__/main.js'), pkgJson('@/x', '/__ROOT__/main.js')
]
