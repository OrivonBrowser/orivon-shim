// The names of ports that `lookupService` gives, as data. The system answers from its own services file; a page has none,
// so this is a fixed table of the common TCP services under the names a Linux services file gives them (IANA's, with the
// few the file renames: `ms-wbt-server`, `http-alt`). A port the table lacks is named by its number, as the system names
// one its services file lacks.

const SERVICES: ReadonlyMap<number, string> = new Map([
  [7, 'echo'], [9, 'discard'], [11, 'systat'], [13, 'daytime'], [15, 'netstat'], [17, 'qotd'], [19, 'chargen'],
  [20, 'ftp-data'], [21, 'ftp'], [22, 'ssh'], [23, 'telnet'], [25, 'smtp'], [37, 'time'], [43, 'whois'], [49, 'tacacs'],
  [53, 'domain'], [70, 'gopher'], [79, 'finger'], [80, 'http'], [88, 'kerberos'], [110, 'pop3'], [111, 'sunrpc'],
  [113, 'auth'], [119, 'nntp'], [135, 'epmap'], [139, 'netbios-ssn'], [143, 'imap2'], [161, 'snmp'], [162, 'snmp-trap'],
  [179, 'bgp'], [389, 'ldap'], [443, 'https'], [445, 'microsoft-ds'], [464, 'kpasswd'], [465, 'submissions'],
  [512, 'exec'], [513, 'login'], [514, 'shell'], [515, 'printer'], [540, 'uucp'], [543, 'klogin'], [544, 'kshell'],
  [554, 'rtsp'], [563, 'nntps'], [587, 'submission'], [631, 'ipp'], [636, 'ldaps'], [749, 'kerberos-adm'],
  [853, 'domain-s'], [873, 'rsync'], [989, 'ftps-data'], [990, 'ftps'], [992, 'telnets'], [993, 'imaps'],
  [995, 'pop3s'], [1433, 'ms-sql-s'], [2049, 'nfs'], [3306, 'mysql'], [3389, 'ms-wbt-server'], [5432, 'postgresql'],
  [5672, 'amqp'], [6379, 'redis'], [6667, 'ircd'], [8080, 'http-alt']
])

/** The service name of a TCP port, or the port as text where the table has none. */
export function serviceName (port: number): string {
  return SERVICES.get(port) ?? String(port)
}
