// page.js without its own require(): a development server serves a page's own files as ES modules.
import fs from 'node:fs'
import { createServer } from 'http'
import dep from 'cjs-dep'

globalThis.page = { readFile: fs.readFile, createServer, dep }
