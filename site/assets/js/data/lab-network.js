// Layer 2: the lab network's services (Skeleton: data/lab-network.js; doctrine sections 3
// and 7). What each VM answers on the lab network: its open TCP ports, the service name
// nmap prints, the version nmap -sV prints, and the SSH banner. features/fake-network.js
// answers ping, nslookup, curl, ssh and nmap from this map and data/commands.js VMS (names
// and addresses); nothing is scanned or sent anywhere.
//
// Authored and fictional: every host is on lab.example or corp.example and every address
// in 198.51.100.0/24. Version strings are the ones those systems ship, as a real scan of
// such a lab would show them. Missions change what is open by adding entries here.

const svc = (port, name, version = '') => Object.freeze({ port, name, version });

export const SERVICES = Object.freeze({
  // Winbows 11 workstation: file sharing and Remote Desktop.
  ws01: Object.freeze([
    svc(135, 'msrpc', 'Macrosoft Winbows RPC'),
    svc(139, 'netbios-ssn', 'Macrosoft Winbows netbios-ssn'),
    svc(445, 'macrosoft-ds', 'Macrosoft Winbows SMB'),
    svc(3389, 'ms-wbt-server', 'Macrosoft Terminal Services'),
  ]),
  // The attacker's box listens on nothing.
  parrot01: Object.freeze([]),
  'ubuntu-blue': Object.freeze([svc(22, 'ssh', 'OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 (Ubuntu Linux; protocol 2.0)')]),
  'ubuntu-red': Object.freeze([svc(22, 'ssh', 'OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 (Ubuntu Linux; protocol 2.0)')]),
  // A domain controller's usual ports.
  dc01: Object.freeze([
    svc(53, 'domain', 'Simple DNS Plus'),
    svc(88, 'kerberos-sec', 'Macrosoft Winbows Kerberos'),
    svc(135, 'msrpc', 'Macrosoft Winbows RPC'),
    svc(139, 'netbios-ssn', 'Macrosoft Winbows netbios-ssn'),
    svc(389, 'ldap', 'Macrosoft Winbows Active Directory LDAP (Domain: corp.example)'),
    svc(445, 'macrosoft-ds', 'Macrosoft Winbows SMB'),
    svc(464, 'kpasswd5', ''),
    svc(636, 'ldapssl', ''),
    svc(3268, 'ldap', 'Macrosoft Winbows Active Directory LDAP (Domain: corp.example)'),
    svc(3389, 'ms-wbt-server', 'Macrosoft Terminal Services'),
  ]),
  web01: Object.freeze([
    svc(22, 'ssh', 'OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 (Ubuntu Linux; protocol 2.0)'),
    svc(80, 'http', 'Apache httpd 2.4.58 ((Ubuntu))'),
    svc(443, 'https', 'Apache httpd 2.4.58 ((Ubuntu))'),
  ]),
  // Corp's mail server (Gone phishing): SMTP in, submission, webmail, IMAP and ManageSieve.
  mail01: Object.freeze([
    svc(22, 'ssh', 'OpenSSH 9.6p1 Ubuntu 3ubuntu13.5 (Ubuntu Linux; protocol 2.0)'),
    svc(25, 'smtp', 'Postfix smtpd'),
    svc(80, 'http', 'Apache httpd 2.4.58 ((Ubuntu))'),
    svc(443, 'https', 'Apache httpd 2.4.58 ((Ubuntu))'),
    svc(587, 'submission', 'Postfix smtpd'),
    svc(993, 'imaps', 'Dovecot imapd (Ubuntu)'),
    svc(4190, 'sieve', 'Dovecot Pigeonhole sieve 1.0'),
  ]),
  router01: Object.freeze([
    svc(22, 'ssh', 'Dropbear sshd 2022.83 (protocol 2.0)'),
    svc(53, 'domain', 'dnsmasq 2.90'),
    svc(80, 'http', 'OpenWrt uHTTPd'),
    svc(443, 'https', 'OpenWrt uHTTPd'),
  ]),
  // An IP camera: its web viewer, RTSP video, and the telnet so many of them leave on.
  cam01: Object.freeze([
    svc(23, 'telnet', 'BusyBox telnetd'),
    svc(80, 'http', 'lighttpd 1.4.59'),
    svc(554, 'rtsp', ''),
  ]),
});

// What each machine's web server says it is (curl -I).
export const HTTP_SERVERS = Object.freeze({
  web01: 'Apache/2.4.58 (Ubuntu)',
  mail01: 'Apache/2.4.58 (Ubuntu)',
  router01: 'uhttpd',
  cam01: 'lighttpd/1.4.59',
});

// How long each one takes to answer a ping, in ms (a small, steady lab).
export const LATENCY = Object.freeze({ default: 0.42, router01: 0.31, cam01: 1.8 });

// DNS records the lab's resolver (dnsmasq on router01) holds beyond the VMs' own names
// (Gone phishing, December 26, 2026). mx: a domain's mail exchangers ({ preference,
// host }); a: names that are not a VM's own host name, with the address they point to.
// c0rp.example (a zero for the o) is the red team's look-alike domain; it points at
// ubuntu-red, which hosts the campaign's mail and landing page. All reserved names and
// lab addresses (doctrine section 3). features/fake-network.js nslookup reads these.
export const DNS_RECORDS = Object.freeze({
  mx: Object.freeze({
    'corp.example': Object.freeze([Object.freeze({ preference: 10, host: 'mail01.corp.example' })]),
    'c0rp.example': Object.freeze([Object.freeze({ preference: 10, host: 'mail.c0rp.example' })]),
  }),
  a: Object.freeze({
    'c0rp.example': '198.51.100.31',
    'mail.c0rp.example': '198.51.100.31',
    'login.c0rp.example': '198.51.100.31',
  }),
});
