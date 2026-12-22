// What the system under the browser does with a file otherwise than Linux, which is what programs are built for: the same
// answers `fs` goes by, so that a program and the site's Node code take turns to append to one file.

export { appendingAlone, appendsWhereTold, onWindows } from '../../../fs/host-system.js'
