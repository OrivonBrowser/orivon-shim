// Run under Node by module-debug.test.ts with NODE_DEBUG=module: Node's own `Module._debug` writing a message on stderr.

require('node:module')._debug('hello %d %s', 5, 'there')
