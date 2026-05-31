// Tests for persistent shell sessions
import assert from 'node:assert/strict';
import { describe, it, after } from 'node:test';
import { shellSessionManager } from '../src/shellSession.ts';

describe('ShellSessionManager', () => {
  let id = null;

  it('starts a session', () => {
    id = shellSessionManager.start({ cwd: '/tmp' });
    assert.ok(typeof id === 'string' && id.length > 10);
  });

  it('runs a command and returns stdout + exitCode', async () => {
    const r = await shellSessionManager.run(id, 'echo hello');
    assert.equal(r.stdout, 'hello');
    assert.equal(r.exitCode, 0);
  });

  it('persists cwd across runs', async () => {
    await shellSessionManager.run(id, 'cd /usr');
    const r = await shellSessionManager.run(id, 'pwd');
    assert.equal(r.stdout, '/usr');
  });

  it('persists environment across runs', async () => {
    await shellSessionManager.run(id, 'export GTM_SHELL_VAR=persisted');
    const r = await shellSessionManager.run(id, 'echo $GTM_SHELL_VAR');
    assert.equal(r.stdout, 'persisted');
  });

  it('captures non-zero exit codes', async () => {
    const r = await shellSessionManager.run(id, 'false');
    assert.equal(r.exitCode, 1);
  });

  it('serializes concurrent runs without interleaving', async () => {
    const [a, b] = await Promise.all([
      shellSessionManager.run(id, 'echo AAA'),
      shellSessionManager.run(id, 'echo BBB'),
    ]);
    assert.equal(a.stdout, 'AAA');
    assert.equal(b.stdout, 'BBB');
  });

  it('errors for an unknown session', async () => {
    const r = await shellSessionManager.run('no-such-session', 'echo x');
    assert.ok(r.error);
  });

  it('closes the session', () => {
    const r = shellSessionManager.close(id);
    assert.equal(r.success, true);
    assert.ok(!shellSessionManager.list().some((s) => s.id === id));
  });

  after(() => {
    shellSessionManager.closeAll();
  });
});
