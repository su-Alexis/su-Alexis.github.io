// Scenario: router01's shared state (Gone phishing, #1046, December 26, 2026). The lab's
// resolver is dnsmasq on router01, logging every query it answers for the missions'
// names: the red act's mail-server lookup, the employee's click (ws01 asking for the
// landing page's address), and, once the blue act sinkholes the look-alike domain, the
// same lookup answered NXDOMAIN.
//
// Read only by features/scenario.js (evidence IDs e-router01-<kind>-<seat>); the lines
// follow the log's own authored lines (data/missions/phish-1.js content.files). OpenWrt
// keeps dnsmasq's log in /tmp (its /var is /tmp), and router01 forwards it to the security
// desk as /var/log/remote/router01/dnsmasq.log. Kinds: service 'dns', method (the record
// type asked for) and path (the name asked for), as features/fake-network.js nslookup
// reports them; state names phish-1's router01 fixtures. Authored and fictional: the
// upstream resolver is a documentation address (192.0.2.53, doctrine section 3).

const DNS_LOG = 'tmp/dnsmasq.log';

export const ROUTER01 = Object.freeze({
  vm: 'router01',
  accounts: Object.freeze(['root']),
  forward: Object.freeze({
    to: 'ubuntu-blue',
    dir: 'var/log/remote/router01',
    files: Object.freeze([Object.freeze({ source: DNS_LOG, as: 'dnsmasq.log' })]),
  }),
  kinds: Object.freeze([
    // PH-R2: where does corp.example take its mail? corp.example is the lab's own zone,
    // so dnsmasq answers from its config.
    Object.freeze({
      id: 'dns-mx', service: 'dns', method: 'MX', path: 'corp.example',
      file: DNS_LOG,
      line: 'Oct 11 {time} dnsmasq[812]: query[MX] corp.example from {ip}\nOct 11 {time} dnsmasq[812]: config corp.example is <MX> mail01.corp.example',
    }),
    // PH-R5: the landing page's address. c0rp.example is outside the lab's zones, so the
    // query is forwarded upstream and the reply logged.
    Object.freeze({
      id: 'dns-lure', service: 'dns', method: 'A', path: 'login.c0rp.example', state: Object.freeze({ dns: 'normal' }),
      file: DNS_LOG,
      line: 'Oct 11 {time} dnsmasq[812]: query[A] login.c0rp.example from {ip}\nOct 11 {time} dnsmasq[812]: forwarded login.c0rp.example to 192.0.2.53\nOct 11 {time} dnsmasq[812]: reply login.c0rp.example is 198.51.100.31',
    }),
    // The finale: the same lookup once address=/c0rp.example/ is live (NXDOMAIN).
    Object.freeze({
      id: 'dns-lure-sinkholed', service: 'dns', method: 'A', path: 'login.c0rp.example', state: Object.freeze({ dns: 'sinkhole' }),
      file: DNS_LOG,
      line: 'Oct 11 {time} dnsmasq[812]: query[A] login.c0rp.example from {ip}\nOct 11 {time} dnsmasq[812]: config login.c0rp.example is NXDOMAIN',
    }),
  ]),
});
