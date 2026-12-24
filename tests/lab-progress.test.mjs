// Layer 2 progress storage (ui/lab-progress.js): versioned, rebuilt from known ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  },
};

const { unlockedGuests, unlockGuests, lockGuests } = await import('../site/assets/js/ui/lab-progress.js');
const { PROGRESS_STORAGE_KEY } = await import('../site/assets/js/core/constants.js');

test('unlocks are remembered, versioned and limited to lockable guests', () => {
  data.clear();
  assert.deepEqual(unlockedGuests(), []);
  assert.deepEqual(unlockGuests(['ubuntu-blue', 'ws01', '__proto__']), ['ubuntu-blue'], 'ws01 is never encrypted');
  assert.deepEqual(unlockGuests(['ubuntu-blue']), [], 'already unlocked');
  assert.deepEqual(unlockGuests(['parrot01', 'ubuntu-blue']), ['parrot01']);
  assert.deepEqual(unlockedGuests(), ['parrot01', 'ubuntu-blue']);
  assert.deepEqual(JSON.parse(data.get(PROGRESS_STORAGE_KEY)), { v: 1, flags: ['vm-parrot01', 'vm-ubuntu-blue'] });
  assert.deepEqual(lockGuests(['parrot01']), ['parrot01']);
  assert.deepEqual(unlockedGuests(), ['ubuntu-blue']);
  assert.deepEqual(lockGuests(['ubuntu-blue', 'parrot01']), ['ubuntu-blue']);
  assert.equal(data.has(PROGRESS_STORAGE_KEY), false, 'an empty record is removed');
});

test('tampered or foreign records read as no progress', () => {
  for (const raw of ['nope', '{"v":2,"flags":["vm-parrot01"]}', '{"v":1,"flags":"vm-parrot01"}', '{"v":1,"flags":["vm-ws01","admin"]}', '{"v":1,"flags":["a","b","c","d"]}']) {
    data.set(PROGRESS_STORAGE_KEY, raw);
    assert.deepEqual(unlockedGuests(), [], raw);
  }
  data.set(PROGRESS_STORAGE_KEY, '{"v":1,"flags":["vm-ubuntu-blue","vm-ubuntu-blue"]}');
  assert.deepEqual(unlockedGuests(), ['ubuntu-blue'], 'duplicates collapse');
  unlockGuests(['parrot01']);
  assert.deepEqual(JSON.parse(data.get(PROGRESS_STORAGE_KEY)).flags, ['vm-parrot01', 'vm-ubuntu-blue']);
});

test('with storage blocked, progress is kept in memory, and goes back to storage when it can', async () => {
  const { missionFlags, addMissionFlags, resetMissions, addEvidence, scenarioFlags } = await import('../site/assets/js/ui/lab-progress.js');
  const { MISSION_FLAG_IDS } = await import('../site/assets/js/features/mission-engine.js');
  const { EVIDENCE_IDS } = await import('../site/assets/js/features/scenario.js');
  data.clear();
  const { localStorage } = window;
  const refuse = () => { throw new Error('blocked'); };
  for (const [name, store] of [
    ['no storage at all', undefined],
    ['storage that throws', { getItem: refuse, setItem: refuse, removeItem: refuse }],
    ['storage that is full', { ...localStorage, setItem: refuse }],
  ]) {
    window.localStorage = store;
    const [first, second] = MISSION_FLAG_IDS;
    assert.deepEqual(addMissionFlags([first]), [first], name);
    assert.deepEqual(addMissionFlags([first]), [], `${name}: a step is new only once`);
    addMissionFlags([second]);
    addEvidence([EVIDENCE_IDS[0]]);
    assert.deepEqual(unlockGuests(['parrot01']), ['parrot01'], name);
    assert.deepEqual(missionFlags(), [first, second], name);
    assert.deepEqual(scenarioFlags(), [EVIDENCE_IDS[0]], name);
    assert.deepEqual(unlockedGuests(), ['parrot01'], name);
    resetMissions();
    assert.deepEqual(missionFlags(), [], name);
    lockGuests(['parrot01']);
    assert.deepEqual(unlockedGuests(), [], name);
  }
  // Storage works again: the next change is stored, and what is stored is what counts.
  unlockGuests(['parrot01']);
  window.localStorage = localStorage;
  unlockGuests(['ubuntu-blue']);
  assert.deepEqual(JSON.parse(data.get(PROGRESS_STORAGE_KEY)).flags, ['vm-parrot01', 'vm-ubuntu-blue']);
  data.clear();
  assert.deepEqual(unlockedGuests(), []);
});
