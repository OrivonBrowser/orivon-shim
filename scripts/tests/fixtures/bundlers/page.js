// A page script as a site writes it: Node's modules by their node: name and their bare name, imported and required,
// a CommonJS package that requires two of them itself, and the main side of @electron/remote.
import fs from 'node:fs'
import { createServer } from 'http'
import { initialize } from '@electron/remote/main'
import dep from 'cjs-dep'
const path = require('path')

globalThis.page = { readFile: fs.readFile, createServer, join: path.join, dep, initialize }
