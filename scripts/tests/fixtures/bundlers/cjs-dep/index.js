// A CommonJS package as npm holds many: it requires Node's modules by their bare names.
const path = require('path')
const EventEmitter = require('events')

module.exports = { joined: path.join('a', 'b'), Emitter: EventEmitter }
