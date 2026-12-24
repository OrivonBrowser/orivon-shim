// The well-known services and protocols programs look up by name, in the form of `/etc/services` and `/etc/protocols`.

const SERVICE_LIST = 'echo 7 tu,discard 9 tu,daytime 13 tu,ftp-data 20 t,ftp 21 t,ssh 22 t,telnet 23 t,smtp 25 t,time 37 tu,whois 43 t,domain 53 tu,bootps 67 u,bootpc 68 u,tftp 69 u,gopher 70 t,finger 79 t,http 80 t,kerberos 88 tu,pop3 110 t,sunrpc 111 tu,auth 113 t,nntp 119 t,ntp 123 u,netbios-ns 137 u,netbios-dgm 138 u,netbios-ssn 139 t,imap2 143 t,snmp 161 tu,snmp-trap 162 tu,bgp 179 t,irc 194 t,ldap 389 tu,https 443 tu,microsoft-ds 445 t,submissions 465 t,syslog 514 u,printer 515 t,submission 587 t,ldaps 636 tu,rsync 873 t,imaps 993 t,pop3s 995 t,socks 1080 t,openvpn 1194 tu,ms-sql-s 1433 t,mysql 3306 t,ms-wbt-server 3389 t,sip 5060 tu,xmpp-client 5222 t,postgresql 5432 t,amqp 5672 t,x11 6000 t,redis 6379 t,http-alt 8080 t'

export const SERVICES = SERVICE_LIST.split(',').flatMap((each) => {
  const [name, port, kinds] = each.split(' ') as [string, string, string]
  return [...kinds].map((kind) => `${name.padEnd(16)}${port}/${kind === 't' ? 'tcp' : 'udp'}`)
}).join('\n') + '\n'

const PROTOCOL_LIST = 'ip 0 IP,icmp 1 ICMP,igmp 2 IGMP,ggp 3 GGP,ipencap 4 IP-ENCAP,st 5 ST,tcp 6 TCP,egp 8 EGP,pup 12 PUP,udp 17 UDP,hmp 20 HMP,xns-idp 22 XNS-IDP,rdp 27 RDP,dccp 33 DCCP,ipv6 41 IPv6,ipv6-route 43 IPv6-Route,ipv6-frag 44 IPv6-Frag,idrp 45 IDRP,rsvp 46 RSVP,gre 47 GRE,esp 50 IPSEC-ESP,ah 51 IPSEC-AH,ipv6-icmp 58 IPv6-ICMP,ipv6-nonxt 59 IPv6-NoNxt,ipv6-opts 60 IPv6-Opts,ospf 89 OSPFIGP,pim 103 PIM,sctp 132 SCTP,udplite 136 UDPLite,raw 255 RAW'

export const PROTOCOLS = PROTOCOL_LIST.split(',').map((each) => each.split(' ').join('\t')).join('\n') + '\n'
