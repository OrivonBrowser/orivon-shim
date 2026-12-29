import fs from 'node:fs'
export const kept = (name, value) => { fs.writeFileSync(name, value); return fs.readFileSync(name, 'utf8') }
