import { kept } from './lib.js'
console.log('printed', process.argv.slice(2).join(' '), kept('print.txt', 'kept'))
