// Builds the site of ../fixtures/bundled-site with every bundler this package has a plugin for, each into a folder of
// `out`: `node build-sites.mjs <the site's folder, with the package installed> <out> [name...]`. The configs are what
// README.md tells a site to write, and nothing more.

import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = createRequire(import.meta.url)
const vite = async (name) => await import(pathToFileURL(join(dirname(here.resolve(`${name}/package.json`)), 'dist', 'node', 'index.js')).href)

export const VITE = { 'vite-7': async () => await vite('vite'), 'vite-8': async () => await vite('vite-8') }

export const viteConfig = async (project) => ({
  root: project, configFile: false, logLevel: 'warn',
  plugins: [(await import(pathToFileURL(createRequire(join(project, 'package.json')).resolve('orivon-shim/vite')).href)).orivonShim()]
})

export const BUILDS = {
  esbuild: async (project, out) => {
    const { build } = await import('esbuild')
    const { orivonShimPlugin, shimAssets } = await import(pathToFileURL(createRequire(join(project, 'package.json')).resolve('orivon-shim')).href)
    await build({ entryPoints: [join(project, 'src/main.js'), join(project, 'src/worker.js')], outdir: join(out, 'src'), outbase: join(project, 'src'), absWorkingDir: project, bundle: true, format: 'esm', platform: 'browser', minify: true, logLevel: 'error', plugins: [orivonShimPlugin()] })
    for (const { name, path } of shimAssets()) copyFileSync(path, join(out, 'src', name))
    copyFileSync(join(out, 'src', 'orivon-node.js'), join(out, 'orivon-node.js'))
    cpSync(join(out, 'src', 'orivon-programs'), join(out, 'orivon-programs'), { recursive: true })
    writeFileSync(join(out, 'index.html'), readFileSync(join(project, 'index.html'), 'utf8').replace('</head>', '<link rel="stylesheet" href="/src/main.css"></head>'))
  },
  'vite-7': async (project, out) => { await (await VITE['vite-7']()).build({ ...await viteConfig(project), build: { outDir: out, emptyOutDir: false } }) },
  'vite-8': async (project, out) => { await (await VITE['vite-8']()).build({ ...await viteConfig(project), build: { outDir: out, emptyOutDir: false } }) },
  webpack: async (project, out) => {
    const { default: webpack } = await import('webpack')
    const { modules } = JSON.parse(readFileSync(createRequire(join(project, 'package.json')).resolve('orivon-shim/aliases'), 'utf8'))
    writeFileSync(join(project, 'css-loader.cjs'), 'module.exports = (source) => `const s = document.createElement("style"); s.textContent = ${JSON.stringify(source)}; document.head.append(s)`\n')
    await new Promise((done, fail) => {
      webpack({
        context: project, mode: 'production', entry: './src/main.js', output: { path: out, filename: 'main.js' }, performance: false,
        module: { rules: [{ test: /\.css$/, use: './css-loader.cjs' }, { test: /\.[cm]?[jt]sx?$/, enforce: 'post', use: 'orivon-shim/webpack' }] },
        resolve: { alias: Object.fromEntries(Object.entries(modules).filter(([name]) => !name.startsWith('node:')).map(([name, to]) => [`${name}$`, to])) },
        plugins: [new webpack.NormalModuleReplacementPlugin(/^node:/, (resource) => { resource.request = modules[resource.request] ?? resource.request })]
      }, (error, stats) => {
        if (error !== null) fail(error)
        else if (stats.hasErrors()) fail(new Error(stats.toString('errors-only')))
        else { if (stats.hasWarnings()) console.warn(stats.toString('errors-warnings')); done() }
      })
    })
    writeFileSync(join(out, 'index.html'), readFileSync(join(project, 'index.html'), 'utf8').replace('type="module" src="/src/main.js"', 'defer src="/main.js"'))
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [project, out, ...names] = process.argv.slice(2)
  for (const name of names.length === 0 ? Object.keys(BUILDS) : names) {
    const to = join(resolve(out), name)
    mkdirSync(to, { recursive: true })
    const began = Date.now()
    try { await BUILDS[name](resolve(project), to); console.log(`built ${name} ${String(Date.now() - began)} ms`) } catch (error) { console.log(`FAILED ${name}: ${error.stack}`); process.exitCode = 1 }
  }
}
