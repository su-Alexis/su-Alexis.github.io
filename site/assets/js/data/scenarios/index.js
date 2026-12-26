// Layer 2: every machine with shared scenario state (features/scenario.js reads only this
// list). One data file per machine, beside data/missions/.

import { WEB01 } from './web01.js';
// Gone phishing (#1046, December 26, 2026): Corp's mail server and the lab's resolver.
import { MAIL01 } from './mail01.js';
import { ROUTER01 } from './router01.js';
// Spray and pray (#1047, December 26, 2026): Corp's domain controller.
import { DC01 } from './dc01.js';

export const SCENARIOS = Object.freeze([WEB01, MAIL01, ROUTER01, DC01]);
