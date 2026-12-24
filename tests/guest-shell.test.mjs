// Layer 2: how a VM's shell reads a line (features/guest-engine.js): quotes, chains, and
// the forms it refuses instead of running half of them. Echoes stay canonical.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { VMS } = await import('../site/assets/js/data/commands.js');
const { bootGuest, runGuest, nodeAt, saveFile } = await import('../site/assets/js/features/guest-engine.js');

const boot = (id) => {
  const guest = bootGuest(VMS.find((vm) => vm.id === id));
  guest.running = () => true;
  return guest;
};
const texts = (result) => result.lines.map((line) => line.text).join('\n');

test('quoted words are one argument, in bash and in PowerShell', () => {
  const u = boot('ubuntu-blue');
  assert.equal(texts(runGuest(u, 'cat "/etc/hostname"')), texts(runGuest(u, 'cat /etc/hostname')));
  assert.equal(runGuest(u, "cat '/etc/hostname'").echo, 'cat /etc/hostname', 'a path with no space needs no quotes');
  assert.equal(runGuest(u, 'cd "/tmp"').failed, false);
  assert.equal(runGuest(u, 'cd').failed, false);
  const made = runGuest(u, 'mkdir "my notes"');
  assert.equal(made.changed, true);
  assert.equal(made.echo, 'mkdir ~/"my notes"');
  assert.ok(nodeAt(u, [...u.home, 'my notes']).dir);
  // The echo works when it is typed back.
  assert.equal(runGuest(u, 'cp /etc/hostname "my notes/host name.txt"').echo, 'cp /etc/hostname ~/"my notes/host name.txt"');
  const again = runGuest(u, 'cat ~/"my notes/host name.txt"');
  assert.equal(again.failed, false);
  assert.equal(again.echo, 'cat ~/"my notes/host name.txt"');
  // sudo passes the words on as they were read.
  assert.equal(texts(runGuest(u, 'sudo cat "my notes/host name.txt"')), texts(again));

  const w = boot('ws01');
  assert.equal(runGuest(w, 'cd "C:\\Users"').failed, false, 'a backslash is only a character in PowerShell');
  assert.deepEqual(w.cwd, ['Users']);
  runGuest(w, 'cd ~');
  assert.equal(runGuest(w, 'md "my notes"').echo, 'mkdir "C:\\Users\\analyst\\my notes"');
  assert.equal(runGuest(w, 'cd "my notes\\"').failed, false);
});

test('a quote left open is refused, and never repeats what was typed', () => {
  for (const [id, line, pattern] of [
    ['ubuntu-blue', 'cat "hunter2', /unexpected EOF while looking for matching `"'/],
    ['ubuntu-blue', "cat 'hunter2", /matching `''/],
    ['ws01', 'type "hunter2', /missing the terminator: "\./],
  ]) {
    const result = runGuest(boot(id), line);
    assert.equal(result.failed, true, line);
    assert.equal(result.echo, null, line);
    assert.match(texts(result), pattern);
    assert.doesNotMatch(texts(result), /hunter2/);
  }
});

test('quoted text keeps its separators, and grep quotes them in its echo', () => {
  const u = boot('ubuntu-blue');
  saveFile(u, u.home, 'log.txt', 'one; two\nGET "/a" | b\nplain');
  assert.equal(texts(runGuest(u, 'grep "one; two" ~/log.txt')), 'one; two');
  assert.equal(runGuest(u, 'grep "one;" ~/log.txt').echo, 'grep "one;" ~/log.txt');
  const quoted = runGuest(u, "grep '\"/a\" |' ~/log.txt");
  assert.equal(texts(quoted), 'GET "/a" | b');
  assert.equal(quoted.echo, 'grep "\\"/a\\" |" ~/log.txt');
  assert.equal(texts(runGuest(u, quoted.echo)), 'GET "/a" | b', 'the echo works when it is typed back');
  assert.equal(runGuest(u, "sed -i 's/one; two/three && four/' ~/log.txt").changed, true);
  assert.match(nodeAt(u, [...u.home, 'log.txt']).content, /^three && four\n/);
});

test('pipes and redirection are refused: nothing runs, nothing typed is kept', () => {
  for (const [id, line] of [
    ['ubuntu-blue', 'cat /etc/hostname > ~/copy.txt'],
    ['ubuntu-blue', 'cat /etc/hostname >~/copy.txt'],
    ['ubuntu-blue', 'cat /etc/hostname | grep lab'],
    ['ubuntu-blue', 'cat /nothere 2>/dev/null'],
    ['ubuntu-blue', 'sudo cat < /etc/hostname'],
    ['router01', 'cat /etc/hostname | grep lab'],
    ['ws01', 'dir > list.txt'],
  ]) {
    const guest = boot(id);
    const result = runGuest(guest, line);
    assert.equal(result.failed, true, line);
    assert.equal(result.echo, null, line);
    assert.equal(result.lines.length, 1, line);
    assert.match(result.lines[0].text, /simulated.*redirection/, line);
    assert.equal(result.results, undefined, 'no mission step');
  }
});

test('a second path is refused instead of ignored', () => {
  const u = boot('ubuntu-blue');
  for (const line of ['ls /etc /var', 'cat /etc/hostname /etc/hosts', 'cd /etc /var', 'mkdir a b']) {
    const result = runGuest(u, line);
    assert.equal(result.failed, true, line);
    assert.equal(result.echo, null, line);
  }
  assert.deepEqual(u.cwd, u.home);
  assert.match(texts(runGuest(boot('ws01'), 'type a.txt b.txt')), /positional parameter/);
});

test('bash: ; always goes on, && only after a command that worked', () => {
  const u = boot('ubuntu-blue');
  const both = runGuest(u, 'cd ..; pwd');
  assert.equal(texts(both), '/home');
  assert.equal(both.echo, 'cd /home; pwd');
  assert.equal(both.results.length, 2, 'one mission result for each command');
  assert.match(texts(runGuest(u, 'cat /nothere; hostname')), /No such file[^]*ubuntu-blue/);
  const mixed = runGuest(u, 'cat /nothere && whoami; hostname');
  assert.doesNotMatch(texts(mixed), new RegExp(`^${u.vm.user}$`, 'm'));
  assert.match(texts(mixed), /ubuntu-blue$/);
  assert.equal(runGuest(u, 'hostname;').echo, 'hostname', 'a ; may end the line');
  for (const line of ['; hostname', 'hostname ;; whoami', 'hostname &&', '&& hostname', ';', 'pwd; pwd; pwd; pwd; pwd']) {
    const result = runGuest(u, line);
    assert.match(texts(result), /^bash: syntax error near unexpected token `(;|&&)'$/, line);
    assert.equal(result.echo, null, line);
  }
});

test('a chain clears the screen where clear stands, and stops at a question', () => {
  const u = boot('ubuntu-blue');
  const cleared = runGuest(u, 'hostname; clear; whoami');
  assert.equal(cleared.clear, true);
  assert.equal(texts(cleared), u.vm.user);
  runGuest(u, 'sudo apt update');
  const asked = runGuest(u, 'sudo apt upgrade; hostname');
  assert.ok(u.confirm, 'apt waits for its answer');
  assert.doesNotMatch(texts(asked), /^ubuntu-blue$/m);
});

test('PowerShell: ; chains, && is a parse error, both only outside quotes', () => {
  const w = boot('ws01');
  assert.equal(runGuest(w, 'hostname; whoami;').echo, 'hostname; whoami');
  assert.match(texts(runGuest(w, 'dir && hostname')), /At line:1 char:5\n.*'&&' is not a valid statement separator/);
  assert.doesNotMatch(texts(runGuest(w, 'type "a && b.txt"')), /statement separator/);
});

test('md C:\\Name means the top of the drive, where the user may not write', () => {
  const w = boot('ws01');
  const root = runGuest(w, 'md C:\\Foo');
  assert.equal(root.failed, true);
  assert.match(texts(root), /Access to the path is denied/);
  assert.equal(root.echo, 'mkdir C:\\Foo');
  assert.equal(nodeAt(w, [...w.home, 'Foo']), null, 'not in the folder the shell is in');
  assert.equal(runGuest(w, 'md C:\\Users\\analyst\\Bar').failed, false);
  assert.equal(runGuest(w, 'md Baz').failed, false);
});
