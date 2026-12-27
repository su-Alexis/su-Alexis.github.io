// Layer 2 Group Policy Management (Spray and pray, #1047, December 27, 2026): the Group
// Policy Management Console and its Group Policy Management Editor on Corp's domain
// controller dc01, the only machine that has them. ui/guest-desktop.js adds the app to that
// Winbows Server desktop only (a Start menu entry after Event Viewer); the window itself comes
// from that file's appWindows. It follows Event Viewer's patterns (ui/guest-eventviewer.js).
//
// Why it exists: on a domain the account policy lives in the Default Domain Policy GPO.
// Writing the domain object directly (Set-ADDefaultDomainPasswordPolicy, net accounts
// /domain in dc01's PowerShell, features/ad-tools.js) is undone at the next Group Policy
// refresh, so the blue team's lasting fix is to edit the GPO here and apply it with
// gpupdate /force. What it shows is features/ad-tools.js gpoSettings() for the shared
// scenario trail (ui/lab-progress.js scenarioFlags), read fresh on every drawing; it redraws
// whenever lab progress changes. The app never keeps its own copy of the settings: an edit
// is sent to the hypervisor, which changes the GPO's fixtures, and the next drawing shows it.
//
// Two views in one window, in the light classic look Server Manager and Event Viewer use on
// dc01 (the gp-* rules at the end of layer2.css), with the lab's parody vendor names
// ("Winbows Settings"):
//   - Group Policy Management: the console tree down to corp.example's Default Domain Policy
//     link, and that GPO's Scope tab (its link, security filtering, WMI filter) with Edit...
//   - Group Policy Management Editor (Edit...; Back returns): the GPO's tree down to Account
//     Policies, whose Password Policy, Account Lockout Policy and Kerberos Policy each list
//     "Policy" / "Policy Setting". Activating a policy opens its Properties panel; only
//     Minimum password length and Account lockout threshold can be changed. Raising the
//     lockout threshold from 0 shows the real "Suggested Value Changes" note.
//
// Mission events (layers/layer2.js; a 'gpo' event becomes features/ad-tools.js gpoEdit's
// effects, reported as the editor's own 'app' 'gpme' result for features/mission-engine.js):
//   app     'gpmc'                             each time the app is opened or brought forward
//   opened  'gpo/default-domain-policy'        the editor opened, once per fresh window
//   gpo     'MinimumPasswordLength=<0..14>'    an accepted change (OK or Apply)
//   gpo     'LockoutBadCount=<0..50>'          likewise
// A 'gpo' event is sent only for a validated number that differs from the GPO's value, and
// never by a redraw.
//
// The Properties field is the only thing a visitor types here (doctrine section 5). Its text
// is read only on OK, Apply or Enter, checked by parseSetting below, and then only the
// validated number is used: in the event and back in the field. A bad entry gets one fixed
// message ("Enter a whole number from 0 to <max>.", the max being authored); the typed text
// is never stored, logged or rendered anywhere but in the field itself. Nothing here touches
// the network or storage (doctrine sections 5 and 8); the view, the selection and the open
// panel live in memory for the window's life, and every string is authored text rendered
// through utils/dom.js.

import { el } from '../utils/dom.js';
import { hasControlChars } from '../utils/validate.js';
import { LIMITS } from '../core/constants.js';
import { gpoSettings, MIN_LENGTH_MAX, LOCKOUT_MAX } from '../features/ad-tools.js';
import { scenarioFlags, onProgress } from './lab-progress.js';

const APP_ID = 'gpmc';
const TITLE = 'Group Policy Management';
const EDITOR_TITLE = 'Group Policy Management Editor';
// The only machine with the console: the domain controller, where the GPO is edited.
const HOST_VM = 'dc01';
const DOMAIN = 'corp.example';
const GPO_NAME = 'Default Domain Policy';
const EDITOR_ROOT = 'Default Domain Policy [DC01.CORP.EXAMPLE] Policy';
const OPENED_GPO = 'gpo/default-domain-policy';
const NOT_DEFINED = 'Not Defined';
// What the real editor suggests (and the data side reports) for the other two lockout
// settings once the threshold is above 0 (features/ad-tools.js gpoSettings).
const SUGGESTED = '30 minutes';

// The first placement, in percent of the desktop (appWindows clamps it).
const PLACEMENT = Object.freeze({ x: 6, y: 5, w: 84, h: 82 });

// The Properties field's limits (doctrine section 5, "Input hardening"): the raw text is
// bounded first, then at most three digits once ASCII spaces are trimmed. The field's
// maxlength is the digit limit. Both are far under every other input limit on the site.
// The field's limits live with the site's other input limits (core/constants.js).
export const SETTING_LIMITS = Object.freeze({ raw: LIMITS.policyValueRaw, digits: LIMITS.policyValueDigits });
// The one message for an entry that is not a whole number in range. Fixed text: only the
// authored maximum goes in; what was typed is never repeated back.
export const settingProblem = (max) => `Enter a whole number from 0 to ${max}.`;
export const READ_ONLY_NOTE = '(simulated) This lab edits Minimum password length and Account lockout threshold.';
// The lab's only hint in this app: an edit changes the GPO, not yet the domain.
export const REFRESH_HINT = 'Changes reach the domain at the next Group Policy refresh. gpupdate /force applies them now.';

const REJECT = Object.freeze({ ok: false });
const DIGITS = /^[0-9]+$/;
// ASCII spaces only, as the terminal trims (doctrine section 5, "Input normalization
// contract"): other whitespace is not trimmed away, so DIGITS then rejects it.
const trimSpaces = (text) => text.replace(/^ +| +$/g, '');

// Checks the Properties field against a setting's maximum: raw length first, then control
// characters, then ASCII-space trimming, then 1 to SETTING_LIMITS.digits digits, then the
// range 0..max. Returns { ok: true, value } or { ok: false } with no reason and no copy of
// the input, so nothing typed can travel further than this function. Signs, decimals,
// exponents, full-width digits and empty text are all refused.
export function parseSetting(raw, max) {
  if (typeof raw !== 'string' || raw.length > SETTING_LIMITS.raw || hasControlChars(raw)) return REJECT;
  const text = trimSpaces(raw);
  if (text.length === 0 || text.length > SETTING_LIMITS.digits || !DIGITS.test(text)) return REJECT;
  const value = Number(text);
  if (!Number.isInteger(max) || max < 0 || value > max) return REJECT;
  return Object.freeze({ ok: true, value });
}

// A setting as the editor shows it: "<n> <unit>", or "Not Defined" for null.
const amount = (value, unit) => (Number.isInteger(value) ? `${value} ${unit}` : NOT_DEFINED);
const onOff = (value) => (typeof value === 'boolean' ? (value ? 'Enabled' : 'Disabled') : NOT_DEFINED);
const fixed = (text) => () => text;

// The editor's three policy areas under Account Policies and their policies, in the real
// editor's order. setting(s) reads gpoSettings; edit marks the two the lab changes: the
// gpoSettings key (also the 'gpo' event's name), its maximum, its unit, and the prompt the
// real Properties dialog shows in front of the number.
const AREAS = Object.freeze([
  Object.freeze({ id: 'password', label: 'Password Policy', policies: Object.freeze([
    { id: 'history', label: 'Enforce password history', setting: (s) => amount(s.PasswordHistorySize, 'passwords remembered') },
    { id: 'max-age', label: 'Maximum password age', setting: (s) => amount(s.MaximumPasswordAge, 'days') },
    // "1 days" is the real editor's wording.
    { id: 'min-age', label: 'Minimum password age', setting: (s) => amount(s.MinimumPasswordAge, 'days') },
    {
      id: 'min-length', label: 'Minimum password length', setting: (s) => amount(s.MinimumPasswordLength, 'characters'),
      edit: Object.freeze({ key: 'MinimumPasswordLength', max: MIN_LENGTH_MAX, unit: 'characters', prompt: 'Password must be at least:' }),
    },
    { id: 'length-audit', label: 'Minimum password length audit', setting: fixed(NOT_DEFINED) },
    { id: 'complexity', label: 'Password must meet complexity requirements', setting: (s) => onOff(s.PasswordComplexity) },
    { id: 'relax', label: 'Relax minimum password length limits', setting: fixed(NOT_DEFINED) },
    { id: 'reversible', label: 'Store passwords using reversible encryption', setting: (s) => onOff(s.ClearTextPassword) },
  ].map(Object.freeze)) }),
  Object.freeze({ id: 'lockout', label: 'Account Lockout Policy', policies: Object.freeze([
    { id: 'duration', label: 'Account lockout duration', setting: (s) => amount(s.LockoutDuration, 'minutes') },
    {
      id: 'threshold', label: 'Account lockout threshold', setting: (s) => amount(s.LockoutBadCount, 'invalid logon attempts'),
      edit: Object.freeze({ key: 'LockoutBadCount', max: LOCKOUT_MAX, unit: 'invalid logon attempts', prompt: 'Account will lock out after:' }),
    },
    { id: 'reset', label: 'Reset account lockout counter after', setting: (s) => amount(s.ResetLockoutCount, 'minutes') },
  ].map(Object.freeze)) }),
  // Kerberos Policy: the domain defaults, shown read-only (the lab does not change them).
  Object.freeze({ id: 'kerberos', label: 'Kerberos Policy', policies: Object.freeze([
    { id: 'logon-restrictions', label: 'Enforce user logon restrictions', setting: fixed('Enabled') },
    { id: 'service-ticket', label: 'Maximum lifetime for service ticket', setting: fixed('600 minutes') },
    { id: 'user-ticket', label: 'Maximum lifetime for user ticket', setting: fixed('10 hours') },
    { id: 'ticket-renewal', label: 'Maximum lifetime for user ticket renewal', setting: fixed('7 days') },
    { id: 'clock-skew', label: 'Maximum tolerance for computer clock synchronization', setting: fixed('5 minutes') },
  ].map(Object.freeze)) }),
]);
const areaOf = (id) => AREAS.find((area) => area.id === id) || AREAS[0];
const policyOf = (id) => AREAS.flatMap((area) => area.policies).find((policy) => policy.id === id) || null;

// Returns the function that opens (or raises) the app, or null for any VM but the domain
// controller, which then never shows the app.
//   load()  the Default Domain Policy's settings right now (gpoSettings' shape); the desktop
//           leaves it out (the live GPO on the shared trail), and tests may pass their own
export function groupPolicyApp({ vm, windows, life, onEvent = () => {}, load = () => gpoSettings(scenarioFlags()) }) {
  if (!vm || vm.id !== HOST_VM) return null;
  let view = 'gpmc'; // 'gpmc' (the console) or 'editor' (the Group Policy Management Editor)
  let areaId = AREAS[0].id; // the editor's selected policy area
  let picked = null; // the policy whose Properties were last opened (its row stays marked)
  // The open Properties panel: { policyId, field, problem }. field is the number field,
  // made once per opening and carried from drawing to drawing so a progress redraw never
  // wipes what is being typed; its text stays inside the field. null when closed.
  let panel = null;
  // The "Suggested Value Changes" note: { value, back } (the accepted threshold, and the
  // control that takes the keyboard when it is dismissed), or null.
  let suggestion = null;
  let sentOpened = false; // whether 'opened' was sent for this window
  let resetList = false;
  let drawnView = null; // the view the current drawing shows (a switch starts its panes at the top)
  let controls = new Map(); // stable keys -> this drawing's controls, so a redraw keeps focus
  let body = null;
  let app = null;
  const control = (key, node) => { controls.set(key, node); return node; };
  const rowKey = (policy) => `row-${policy.id}`;
  const settings = () => load() || {};

  // ---------- Actions ----------

  // Edit...: the editor for the Default Domain Policy, reported once per window.
  function openEditor() {
    view = 'editor';
    resetList = true;
    redraw(`area-${areaId}`);
    if (sentOpened) return;
    sentOpened = true;
    onEvent('opened', OPENED_GPO);
  }

  // Back: the console again (an open panel closes, as closing the real editor does).
  function closeEditor() {
    view = 'gpmc';
    panel = null;
    suggestion = null;
    redraw('edit');
  }

  function pickArea(id) {
    if (id === areaId) return;
    areaId = id;
    picked = null;
    resetList = true;
    redraw(`area-${id}`);
  }

  // The number field of an editable policy's Properties, holding the GPO's value as it is
  // now. Enter is OK, as the real dialog's default button.
  function makeField(policy) {
    const current = settings()[policy.edit.key];
    const input = el('input', {
      className: 'gp-input',
      attrs: {
        type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
        maxlength: String(SETTING_LIMITS.digits), 'aria-invalid': 'false',
        'aria-label': `${policy.label}, in ${policy.edit.unit}, from 0 to ${policy.edit.max}`,
      },
    });
    // Fixed values on known-safe properties (utils/dom.js allows only type="text" inputs):
    // a phone shows its number pad, and the field starts with the GPO's own number.
    input.inputMode = 'numeric';
    input.value = Number.isInteger(current) ? String(current) : '0';
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit(true);
    });
    return input;
  }

  // A row activated: its Properties panel. The keyboard goes to the field (editable) or OK.
  function openProperties(policy) {
    picked = policy.id;
    suggestion = null;
    panel = { policyId: policy.id, field: policy.edit ? makeField(policy) : null, problem: false };
    redraw(panel.field ? 'prop-field' : 'prop-ok');
    if (panel?.field && typeof panel.field.select === 'function') panel.field.select();
  }

  // Cancel (or OK on a read-only policy, or Escape): the panel closes, nothing is sent.
  function closeProperties() {
    const policy = panel ? policyOf(panel.policyId) : null;
    panel = null;
    redraw(policy ? rowKey(policy) : undefined);
  }

  // OK (close) or Apply: the field's text goes straight to parseSetting and is not kept. A
  // refusal shows the fixed message, marks the field and gives it the keyboard back. A valid
  // number different from the GPO's is drawn first, then sent as one 'gpo' event; the
  // hypervisor changes the GPO and the progress redraw shows the new value. Raising the
  // lockout threshold from 0 shows the real "Suggested Value Changes" note.
  function commit(close) {
    const policy = panel ? policyOf(panel.policyId) : null;
    if (!policy || !policy.edit || !panel.field) {
      closeProperties();
      return;
    }
    const { field } = panel;
    const result = parseSetting(field.value, policy.edit.max);
    if (!result.ok) {
      panel.problem = true;
      field.setAttribute('aria-invalid', 'true');
      redraw('prop-field');
      return;
    }
    panel.problem = false;
    field.setAttribute('aria-invalid', 'false');
    const before = settings()[policy.edit.key];
    const changed = result.value !== before;
    const after = close ? rowKey(policy) : 'prop-apply';
    if (close) panel = null;
    else field.value = String(result.value); // the validated number, never the raw text
    if (changed && policy.edit.key === 'LockoutBadCount' && before === 0 && result.value > 0) {
      suggestion = { value: result.value, back: after };
    }
    redraw(suggestion ? 'suggest-ok' : after);
    if (changed) onEvent('gpo', `${policy.edit.key}=${result.value}`);
  }

  function dismissSuggestion() {
    const back = suggestion ? suggestion.back : undefined;
    suggestion = null;
    redraw(back);
  }

  // ---------- Drawing ----------

  // One tree entry: a label (a button when it can be picked), then its open children.
  //   kind     the icon class (is-console, is-forest, is-folder, is-domain, is-gpo, ...)
  //   open     whether it shows its children (the expanded mark)
  //   crumb    kept as the breadcrumb's one label in a narrow window
  function treeNode(label, { kind = '', open = false, crumb = false, current = false, button = null } = {}, kids = []) {
    const cls = `gp-node-label ${kind}${open ? ' is-open' : ''}${crumb ? ' is-crumb' : ''}${current ? ' is-current' : ''}`;
    const head = button || el('span', { className: cls, text: label, attrs: current ? { 'aria-current': 'true' } : {} });
    if (button) button.className = cls;
    return el('li', { className: 'gp-node' }, [head, ...(kids.length ? [el('ul', { className: 'gp-tree-list' }, kids)] : [])]);
  }

  // The arrow keys, Home and End move between a group's buttons (rows, or tree areas).
  function arrowKeys(pane, buttons) {
    pane.addEventListener('keydown', (press) => {
      const at = buttons.indexOf(document.activeElement);
      if (at === -1) return;
      const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[press.key];
      if (next === undefined) return;
      press.preventDefault();
      buttons[Math.max(0, Math.min(buttons.length - 1, next))].focus();
    });
  }

  // The console tree: one open branch down to the domain's Default Domain Policy link, which
  // is the one showing (not interactive: there is nothing else to pick).
  function consoleTree() {
    return el('div', { className: 'gp-tree', attrs: { role: 'group', 'aria-label': 'Console tree' } }, [
      el('ul', { className: 'gp-tree-list' }, [
        treeNode(TITLE, { kind: 'is-console', open: true }, [
          treeNode(`Forest: ${DOMAIN}`, { kind: 'is-forest', open: true }, [
            treeNode('Domains', { kind: 'is-folder', open: true }, [
              treeNode(DOMAIN, { kind: 'is-domain', open: true, crumb: true }, [
                treeNode(GPO_NAME, { kind: 'is-link', current: true }),
                treeNode('Group Policy Objects', { kind: 'is-folder' }),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
  }

  // A small table with authored cells (header row first), for the Scope tab.
  function table(label, header, rows) {
    const line = (cells, role, cls) => el('div', { className: `gp-table-row${cls}`, attrs: { role: 'row' } }, cells.map((text, n) => el('span', { className: `gp-table-cell gp-col-${n}`, text, attrs: { role } })));
    return el('div', { className: 'gp-table', attrs: { role: 'table', 'aria-label': label } }, [
      line(header, 'columnheader', ' is-head'),
      ...rows.map((cells) => line(cells, 'cell', '')),
    ]);
  }

  // The Default Domain Policy's Scope tab, with Edit... (the real console's Action menu and
  // right-click entry, as a button here).
  function scopePane() {
    const edit = control('edit', el('button', { className: 'gp-button gp-edit', text: 'Edit...', attrs: { 'aria-label': `Edit ${GPO_NAME}` } }));
    edit.addEventListener('click', openEditor);
    const section = (text) => el('p', { className: 'gp-section', text });
    return el('section', { className: 'gp-pane gp-scope', attrs: { 'aria-label': GPO_NAME } }, [
      el('div', { className: 'gp-pane-head' }, [el('p', { className: 'gp-pane-title', text: GPO_NAME }), edit]),
      // The GPO's tabs, for their look only: the Scope tab is the one showing.
      el('div', { className: 'gp-tabs', attrs: { 'aria-hidden': 'true' } }, ['Scope', 'Details', 'Settings', 'Delegation'].map((text, n) => el('span', { className: `gp-tab${n === 0 ? ' is-current' : ''}`, text }))),
      el('div', { className: 'gp-scope-body' }, [
        section('Links'),
        el('p', { className: 'gp-text', text: `Display links in this location: ${DOMAIN}` }),
        el('p', { className: 'gp-text', text: 'The following sites, domains, and OUs are linked to this GPO:' }),
        table('Links', ['Location', 'Enforced', 'Link Enabled', 'Path'], [[DOMAIN, 'No', 'Yes', DOMAIN]]),
        section('Security Filtering'),
        el('p', { className: 'gp-text', text: 'The settings in this GPO can only apply to the following groups, users, and computers:' }),
        table('Security Filtering', ['Name'], [['Authenticated Users']]),
        section('WMI Filtering'),
        el('p', { className: 'gp-text', text: 'This GPO is linked to the following WMI filter:' }),
        el('p', { className: 'gp-text gp-none', text: '<none>' }),
      ]),
    ]);
  }

  // The editor's tree: one open branch down to Account Policies, whose three areas are
  // buttons; the selected one is aria-current.
  function editorTree() {
    const buttons = AREAS.map((area) => {
      const current = area.id === areaId;
      const button = control(`area-${area.id}`, el('button', { text: area.label, attrs: current ? { 'aria-current': 'true' } : {} }));
      button.addEventListener('click', () => pickArea(area.id));
      return { area, button, current };
    });
    const pane = el('div', { className: 'gp-tree', attrs: { role: 'group', 'aria-label': 'Policy tree' } }, [
      el('ul', { className: 'gp-tree-list' }, [
        treeNode(EDITOR_ROOT, { kind: 'is-gpo', open: true }, [
          treeNode('Computer Configuration', { kind: 'is-computer', open: true }, [
            treeNode('Policies', { kind: 'is-folder', open: true }, [
              treeNode('Winbows Settings', { kind: 'is-folder', open: true }, [
                treeNode('Security Settings', { kind: 'is-security', open: true }, [
                  treeNode('Account Policies', { kind: 'is-folder', open: true, crumb: true },
                    buttons.map(({ area, button, current }) => treeNode(area.label, { kind: 'is-area', current, button }))),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]);
    arrowKeys(pane, buttons.map((entry) => entry.button));
    return pane;
  }

  // The selected area's policies: a header row, then one row button per policy. Enter,
  // Space or a click opens its Properties; the arrow keys, Home and End move between rows.
  function policyList(area, values) {
    const rows = area.policies.map((policy) => {
      const marked = policy.id === picked;
      const setting = policy.setting(values);
      const row = control(rowKey(policy), el('button', {
        className: `gp-row${marked ? ' is-picked' : ''}${policy.edit ? ' is-editable' : ''}`,
        attrs: { 'aria-pressed': String(marked), 'aria-label': `${policy.label}: ${setting}` },
      }, [
        el('span', { className: 'gp-cell gp-policy', text: policy.label }),
        el('span', { className: 'gp-cell gp-setting', text: setting }),
      ]));
      row.addEventListener('click', () => openProperties(policy));
      return row;
    });
    const pane = el('div', { className: 'gp-list', attrs: { role: 'group', 'aria-label': area.label } }, [
      el('div', { className: 'gp-columns', attrs: { 'aria-hidden': 'true' } }, [
        el('span', { className: 'gp-cell gp-policy', text: 'Policy' }),
        el('span', { className: 'gp-cell gp-setting', text: 'Policy Setting' }),
      ]),
      ...rows,
    ]);
    arrowKeys(pane, rows);
    return pane;
  }

  // The check box in front of "Define this policy setting": drawn in CSS, not interactive
  // (the lab's policies stay defined, as the Default Domain Policy's are).
  const defineBox = (checked) => el('p', { className: 'gp-define' }, [
    el('span', { className: `gp-check${checked ? ' is-checked' : ''}`, attrs: { role: 'checkbox', 'aria-checked': String(checked), 'aria-readonly': 'true', 'aria-label': 'Define this policy setting' } }),
    el('span', { text: 'Define this policy setting', attrs: { 'aria-hidden': 'true' } }),
  ]);

  // A panel's buttons, in the real dialog's order.
  function dialogButtons(entries) {
    return el('div', { className: 'gp-dialog-buttons' }, entries.map(([key, text, action, disabled]) => {
      const button = control(key, el('button', { className: 'gp-button', text }));
      button.disabled = Boolean(disabled);
      button.addEventListener('click', action);
      return button;
    }));
  }

  // "<Policy> Properties": the Security Policy Setting tab. Editable policies show the
  // prompt, the number field and the unit, then the fixed message after a refusal;
  // read-only ones show their setting and the lab's note. Escape is Cancel.
  function propertiesPanel(values) {
    const policy = policyOf(panel.policyId);
    const setting = policy.setting(values);
    const content = policy.edit ? [
      defineBox(true),
      el('div', { className: 'gp-prompt' }, [
        el('span', { className: 'gp-prompt-text', text: policy.edit.prompt, attrs: { 'aria-hidden': 'true' } }),
        control('prop-field', panel.field),
        el('span', { className: 'gp-unit', text: policy.edit.unit, attrs: { 'aria-hidden': 'true' } }),
      ]),
      el('p', { className: 'gp-problem', text: panel.problem ? settingProblem(policy.edit.max) : '', attrs: { role: 'alert' } }),
    ] : [
      defineBox(setting !== NOT_DEFINED),
      el('p', { className: 'gp-value', text: setting }),
      el('p', { className: 'gp-note', text: READ_ONLY_NOTE }),
    ];
    const dialog = el('section', { className: 'gp-dialog', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': `${policy.label} Properties` } }, [
      el('p', { className: 'gp-dialog-title', text: `${policy.label} Properties` }),
      el('div', { className: 'gp-tabs', attrs: { 'aria-hidden': 'true' } }, ['Security Policy Setting', 'Explain'].map((text, n) => el('span', { className: `gp-tab${n === 0 ? ' is-current' : ''}`, text }))),
      el('div', { className: 'gp-dialog-body' }, [
        el('p', { className: 'gp-dialog-policy', text: policy.label }),
        ...content,
      ]),
      dialogButtons(policy.edit ? [
        ['prop-ok', 'OK', () => commit(true)],
        ['prop-cancel', 'Cancel', closeProperties],
        ['prop-apply', 'Apply', () => commit(false)],
      ] : [
        ['prop-ok', 'OK', closeProperties],
        ['prop-cancel', 'Cancel', closeProperties],
        ['prop-apply', 'Apply', () => {}, true],
      ]),
    ]);
    dialog.addEventListener('keydown', (press) => {
      if (press.key !== 'Escape') return;
      press.preventDefault();
      closeProperties();
    });
    return dialog;
  }

  // "Suggested Value Changes", as the real editor shows it after the lockout threshold
  // leaves 0. Only the validated number goes into its text. OK, Enter or Escape dismisses it.
  function suggestionPanel() {
    const dialog = el('section', { className: 'gp-dialog is-suggest', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Suggested Value Changes' } }, [
      el('p', { className: 'gp-dialog-title', text: 'Suggested Value Changes' }),
      el('div', { className: 'gp-dialog-body' }, [
        el('p', { className: 'gp-suggest-text', text: `Because the value of Account lockout threshold is now ${suggestion.value} invalid logon attempts, the settings for the following items will be changed to suggested values.` }),
        table('Suggested settings', ['Policy', 'Suggested Setting'], [
          ['Account lockout duration', SUGGESTED],
          ['Reset account lockout counter after', SUGGESTED],
        ]),
      ]),
      dialogButtons([['suggest-ok', 'OK', dismissSuggestion]]),
    ]);
    dialog.addEventListener('keydown', (press) => {
      if (press.key !== 'Escape') return;
      press.preventDefault();
      dismissSuggestion();
    });
    return dialog;
  }

  function editorView(values) {
    const area = areaOf(areaId);
    const back = control('back', el('button', { className: 'gp-back', text: 'Back', attrs: { 'aria-label': `Back to ${TITLE}` } }));
    back.addEventListener('click', closeEditor);
    const main = el('div', { className: 'gp-main' }, [
      editorTree(),
      el('section', { className: 'gp-pane', attrs: { 'aria-label': area.label } }, [
        policyList(area, values),
        el('p', { className: 'gp-hint', text: REFRESH_HINT }),
      ]),
    ]);
    const bar = el('div', { className: 'gp-caption' }, [back, el('p', { className: 'gp-caption-title', text: EDITOR_TITLE })]);
    // An open panel is modal, as the real dialogs are: the editor behind it takes no
    // clicks or keyboard focus until it closes (inert is a known-safe DOM property).
    const modal = Boolean(panel || suggestion);
    main.inert = modal;
    bar.inert = modal;
    const dialogs = [];
    if (panel) {
      const props = propertiesPanel(values);
      props.inert = Boolean(suggestion);
      dialogs.push(props);
    }
    if (suggestion) dialogs.push(suggestionPanel());
    return [bar, main, ...dialogs];
  }

  function drawBody() {
    controls = new Map();
    drawnView = view;
    const values = settings();
    return el('div', { className: `gp is-${view}` }, [
      // The console's menu bar, for its look only.
      el('div', { className: 'gp-menubar', attrs: { 'aria-hidden': 'true' } }, ['File', 'Action', 'View', 'Window', 'Help'].map((text) => el('span', { text }))),
      ...(view === 'editor' ? editorView(values) : [el('div', { className: 'gp-main' }, [consoleTree(), scopePane()])]),
    ]);
  }

  // Where the keyboard goes when its control is gone from the new drawing: the top panel's
  // first button, else the list's first row, else Edit... or Back.
  function fallbackFocus() {
    if (suggestion) return controls.get('suggest-ok');
    if (panel) return controls.get(panel.field ? 'prop-field' : 'prop-ok');
    return body?.querySelector('.gp-row') || controls.get('edit') || controls.get('back');
  }

  // Redraws in place: keeps the window where it is (never raised over the terminal), the
  // panes' scroll, and the keyboard on the same control (by key), like Event Viewer. The
  // Properties field is the same element in every drawing, so its text and caret stay.
  // focusKey: the control to focus after an action (the clicked one, or where it leads).
  function redraw(focusKey) {
    if (!app || !windows.isOpen(APP_ID)) return;
    const focused = typeof focusKey === 'string' ? focusKey : [...controls].find(([, node]) => node === document.activeElement)?.[0];
    const field = panel ? panel.field : null;
    const caret = focused === 'prop-field' && field && document.activeElement === field ? [field.selectionStart, field.selectionEnd] : null;
    const sameView = drawnView === view;
    const listScroll = resetList || !sameView ? 0 : body?.querySelector('.gp-list')?.scrollTop || 0;
    const treeScroll = sameView ? body?.querySelector('.gp-tree')?.scrollTop || 0 : 0;
    resetList = false;
    body = drawBody();
    windows.retitle(app, TITLE, body);
    const list = body.querySelector('.gp-list');
    const tree = body.querySelector('.gp-tree');
    if (list) list.scrollTop = listScroll;
    if (tree) tree.scrollTop = treeScroll;
    if (!focused) return;
    const next = controls.get(focused);
    (next && !next.disabled ? next : fallbackFocus())?.focus({ preventScroll: typeof focusKey !== 'string' });
    if (caret && next === field && Number.isInteger(caret[0]) && typeof field.setSelectionRange === 'function') field.setSelectionRange(caret[0], caret[1]);
  }

  function openApp() {
    if (windows.isOpen(APP_ID)) {
      // Already open: bring it forward and catch up with any change made meanwhile.
      app = windows.open(APP_ID);
      redraw();
    } else {
      // A fresh window: the console on the Default Domain Policy, no panel, the editor on
      // Password Policy for when it opens, and nothing reported yet.
      view = 'gpmc';
      areaId = AREAS[0].id;
      picked = null;
      panel = null;
      suggestion = null;
      sentOpened = false;
      resetList = false;
      body = drawBody();
      app = windows.open(APP_ID, TITLE, body, PLACEMENT);
      controls.get('edit')?.focus();
    }
    onEvent('app', APP_ID);
  }

  // A GPO edit landing, gpupdate, a mission reset: the shared lab state changed. Released
  // when the desktop goes.
  life.onDestroy(onProgress(redraw));
  return openApp;
}
