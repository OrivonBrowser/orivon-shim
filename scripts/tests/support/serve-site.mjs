// Serves the site of ../fixtures/bundled-site with a Vite dev server: `node serve-site.mjs <project> <vite-7|vite-8> <port>`.
import { VITE, viteConfig } from './build-sites.mjs'

const [project, name, port] = process.argv.slice(2)
const { createServer } = await VITE[name]()
const server = await createServer({
  ...await viteConfig(project), logLevel: 'info', cacheDir: `node_modules/.vite/${name}`,
  server: { host: '127.0.0.1', port: Number(port), strictPort: true, headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } }
})
await server.listen()
console.log(`serving on ${port}`)
