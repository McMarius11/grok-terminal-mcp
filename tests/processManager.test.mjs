// Basic tests for processManager
import assert from 'node:assert/strict';
import { describe, it, after } from 'node:test';
import { processManager } from '../src/processManager.ts';

describe('ProcessManager', () => {
  let sessionId = null;

  it('should start a simple background process', () => {
    sessionId = processManager.start('node -e "setTimeout(() => {}, 5000)"', { cwd: process.cwd() });
    assert.ok(typeof sessionId === 'string');
    assert.ok(sessionId.length > 10);
  });

  it('should list the running process', () => {
    const list = processManager.list();
    const found = list.find(p => p.id === sessionId);
    assert.ok(found, 'Process should appear in list');
    assert.equal(found.running, true);
  });

  it('should be able to read output (even if empty)', () => {
    const output = processManager.readOutput(sessionId, {});
    assert.ok(output);
    assert.equal(typeof output.stdout, 'string');
  });

  it('should accumulate output over multiple reads', async () => {
    // Start a process that produces output over time
    const id = processManager.start('node -e "let i=0; setInterval(() => console.log(\'tick-\' + ++i), 100)"', {});

    // Wait a bit for some output
    await new Promise(r => setTimeout(r, 450));

    const output1 = processManager.readOutput(id);
    processManager.kill(id);

    assert.ok(output1.stdout.length > 0, 'Should have captured some output');
    assert.ok(output1.stdout.includes('tick-'), 'Should contain tick messages');
  });

  it('should kill the process successfully', () => {
    const result = processManager.kill(sessionId);
    assert.equal(result.success, true);
  });

  it('should return error when killing non-existing process', () => {
    const result = processManager.kill('non-existent-id-12345');
    assert.equal(result.success, false);
    assert.ok(result.error);
  });

  it('should still allow reading output after process was killed', () => {
    const output = processManager.readOutput(sessionId);
    assert.ok(output);
    // stdout/stderr may be empty or partial, that's fine
  });

  after(() => {
    // Cleanup any remaining processes
    processManager.cleanup?.();
  });
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('ProcessManager - new behaviors', () => {
  it('should pass env vars to the process', async () => {
    const id = processManager.start(
      'node -e "console.log(process.env.PM_TEST_VAR)"',
      { env: { PM_TEST_VAR: 'pm-env-works' } }
    );
    await wait(500);
    const out = processManager.readOutput(id);
    assert.ok(out.stdout.includes('pm-env-works'), 'env var should reach the process');
  });

  it('should accept stdin and feed it to the process', async () => {
    const id = processManager.start('cat', {});
    const res = processManager.writeStdin(id, 'piped-input\n', true);
    assert.equal(res.success, true);
    await wait(400);
    const out = processManager.readOutput(id);
    assert.ok(out.stdout.includes('piped-input'), 'cat should echo stdin back');
  });

  it('writeStdin should fail for unknown session', () => {
    const res = processManager.writeStdin('no-such-id', 'x');
    assert.equal(res.success, false);
    assert.ok(res.error);
  });

  it('cleanup should remove finished processes', async () => {
    const id = processManager.start('node -e "console.log(\'done\')"', {});
    await wait(500);
    processManager.cleanup();
    const stillListed = processManager.list().some((p) => p.id === id);
    assert.equal(stillListed, false, 'finished process should be cleaned up');
  });

  it('killAll should terminate all running processes', async () => {
    const a = processManager.start('node -e "setInterval(()=>{},1000)"', {});
    const b = processManager.start('node -e "setInterval(()=>{},1000)"', {});
    await wait(300);
    const { killed } = processManager.killAll();
    assert.ok(killed >= 2, 'should report killing at least the two started');
    await wait(200);
    const list = processManager.list();
    assert.ok(!list.some((p) => (p.id === a || p.id === b) && p.running), 'no started process should still be running');
  });

  it('kill should terminate the whole process tree (grandchild)', async () => {
    // node spawns a `sleep` grandchild and prints its pid; killing the session
    // must take the grandchild down too (process-group kill).
    const id = processManager.start(
      'node -e "const cp=require(\'child_process\'); const c=cp.spawn(\'sleep\',[\'30\']); console.log(c.pid);"',
      {}
    );
    await wait(600);
    const out = processManager.readOutput(id);
    const childPid = parseInt(String(out.stdout).trim(), 10);
    assert.ok(Number.isInteger(childPid) && childPid > 0, 'should have captured grandchild pid');

    processManager.kill(id);
    await wait(400);

    let alive = true;
    try {
      process.kill(childPid, 0); // signal 0 = liveness probe
    } catch {
      alive = false;
    }
    assert.equal(alive, false, 'grandchild should be killed by tree-kill');
  });

  after(() => {
    processManager.cleanup?.();
  });
});