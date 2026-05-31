// Basic tests for the executor module
import assert from 'node:assert/strict';
import { describe, it, beforeEach, afterEach } from 'node:test';
import fs from 'node:fs/promises';
import { executeCommand } from '../src/executor.ts';
import { loadConfig } from '../src/config.ts';

const config = loadConfig('/tmp/nonexistent-path-for-tests');

describe('Executor', () => {
  it('should execute a simple allowed command', async () => {
    const result = await executeCommand('echo hello', config, { timeout: 5000 });
    assert.equal(result.exitCode, 0);
    assert.ok(result.stdout.includes('hello'));
  });

  it('should block dangerous commands', async () => {
    await assert.rejects(
      async () => await executeCommand('rm -rf /', config),
      /Blocked pattern/
    );
  });

  it('should block dangerous commands even with arguments', async () => {
    await assert.rejects(
      async () => await executeCommand('rm -rf / --no-preserve-root', config),
      /Blocked pattern/
    );
  });

  it('should block dangerous commands case-insensitively', async () => {
    await assert.rejects(
      async () => await executeCommand('RM -rf /etc', config),
      /Blocked pattern/
    );
  });

  it('should resolve shortcuts', async () => {
    const result = await executeCommand('build', config, { timeout: 1000 });
    assert.ok(result.command.includes('build'));
  });

  it('should not allow shortcuts to bypass blocked patterns', async () => {
    // Even if someone defines a malicious shortcut, the underlying command must still be checked
    // (This test assumes no malicious shortcuts are in the default test config)
    const maliciousConfig = {
      ...config,
      projectShortcuts: {
        ...config.projectShortcuts,
        "evil": "rm -rf /"
      }
    };

    await assert.rejects(
      async () => await executeCommand('evil', maliciousConfig),
      /Blocked pattern/
    );
  });

  it('should respect custom timeout', async () => {
    const start = Date.now();
    // Use a node command that runs for a while instead of 'sleep' (which may be blocked)
    const result = await executeCommand('node -e "setTimeout(() => {}, 2000)"', config, { timeout: 500 });
    const duration = Date.now() - start;
    assert.ok(duration < 1500, 'Should have timed out before 1.5s');
    assert.ok(result.exitCode !== 0 || result.stderr.includes('timeout') || result.stderr.includes('signal'));
  });

  it('should return proper error info for blocked commands', async () => {
    try {
      await executeCommand('rm -rf /etc/passwd', config);
      assert.fail('Should have thrown');
    } catch (err) {
      assert.ok(err.message.includes('Blocked'));
    }
  });

  it('should pass through per-command env vars', async () => {
    const result = await executeCommand(
      'node -e "process.stdout.write(process.env.GROK_TEST_VAR || \'\')"',
      config,
      { timeout: 5000, env: { GROK_TEST_VAR: 'env-works' } }
    );
    assert.equal(result.exitCode, 0);
    assert.ok(result.stdout.includes('env-works'));
  });

  it('should reject shell metacharacters in strict mode', async () => {
    const strict = { ...config, securityMode: 'strict' };
    await assert.rejects(
      async () => await executeCommand('echo a && echo b', strict, { timeout: 5000 }),
      /strict/i
    );
  });

  it('should run clean commands in strict mode', async () => {
    const strict = { ...config, securityMode: 'strict' };
    const result = await executeCommand('echo hello', strict, { timeout: 5000 });
    assert.equal(result.exitCode, 0);
    assert.ok(result.stdout.includes('hello'));
  });
});

// Tests for output normalization (new in 0.4.x)
import { truncateOutput, normalizeForMcp } from '../src/executor.ts';

describe('Output Normalization', () => {
  it('should not truncate small outputs', () => {
    const result = truncateOutput('hello world', 100);
    assert.equal(result.truncated, false);
    assert.equal(result.text, 'hello world');
  });

  it('should truncate large outputs and mark them', () => {
    const longText = 'x'.repeat(10000);
    const result = truncateOutput(longText, 1000);
    assert.equal(result.truncated, true);
    assert.ok(result.text.includes('TRUNCATED'));
    assert.ok(result.text.length < longText.length);
  });

  it('normalizeForMcp should include truncated and totalBytes fields', () => {
    const fakeResult = {
      stdout: 'a'.repeat(5000),
      stderr: '',
      exitCode: 0,
      durationMs: 10,
      command: 'echo test'
    };
    const normalized = normalizeForMcp(fakeResult, 2000);
    assert.equal(normalized.truncated, true);
    assert.ok(normalized.totalBytes.stdout > 2000);
  });

  it('normalizeForMcp should correctly carry the cancelled flag', () => {
    const fakeResult = {
      stdout: 'partial output',
      stderr: '',
      exitCode: 130,
      durationMs: 500,
      command: 'long running command',
      cancelled: true
    };
    const normalized = normalizeForMcp(fakeResult, 10000);
    assert.equal(normalized.cancelled, true);
    assert.equal(normalized.exitCode, 130);
  });

  it('truncateOutput should handle empty and null input gracefully', () => {
    assert.deepEqual(truncateOutput('', 100), { text: '', truncated: false, originalLength: 0 });
    assert.deepEqual(truncateOutput(null, 100), { text: '', truncated: false, originalLength: 0 });
  });

  it('truncateOutput should produce head + tail with marker for very large output', () => {
    const huge = 'LINE\n'.repeat(5000);
    const result = truncateOutput(huge, 2000);
    assert.equal(result.truncated, true);
    assert.ok(result.text.includes('[... TRUNCATED'));
    // Should contain beginning and end
    assert.ok(result.text.startsWith('LINE'));
    assert.ok(result.text.endsWith('LINE\n'));
  });
});

// ============================================
// Tests for new Structured File Tools
// ============================================

import {
  applyEdits,
  readTextFile,
  writeFileContent,
  searchFiles,
  codeSearch,
  moveFile,
  getDirectoryTree,
  applyUnifiedPatch,
} from '../src/fileTools.ts';
import { createTwoFilesPatch } from 'diff';

import os from 'os';
import path from 'path';

describe('Structured File Tools (basic)', () => {
  it('readTextFile should read full content', async () => {
    const filePath = path.join(os.tmpdir(), `read-test-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'hello\nworld');
    const content = await readTextFile(filePath);
    assert.ok(content.includes('hello'));
    await fs.unlink(filePath);
  });

  it('applyEdits should apply simple replacement', async () => {
    const filePath = path.join(os.tmpdir(), `edit-test-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'hello world');
    await applyEdits(filePath, [
      { oldText: 'hello world', newText: 'hello universe' }
    ]);
    const newContent = await fs.readFile(filePath, 'utf8');
    assert.equal(newContent.trim(), 'hello universe');
    await fs.unlink(filePath);
  });

  it('searchFiles should find pattern', async () => {
    const dir = path.join(os.tmpdir(), `search-test-${Date.now()}`);
    await fs.mkdir(dir);
    const file1 = path.join(dir, 'a.txt');
    await fs.writeFile(file1, 'foo bar');

    const results = await searchFiles(dir, 'foo');
    assert.ok(results.length >= 1);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

// ============================================
// Cancellation Tests
// ============================================

describe('Cancellation (basic)', () => {
  it('applyEdits should throw on aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();

    const filePath = path.join(os.tmpdir(), `cancel-test-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'test');

    await assert.rejects(
      async () => await applyEdits(filePath, [{ oldText: 'test', newText: 'changed' }], false, controller.signal),
      /cancelled/i
    );

    await fs.unlink(filePath);
  });
});

describe('edit_file uniqueness', () => {
  it('rejects an ambiguous (non-unique) oldText', async () => {
    const filePath = path.join(os.tmpdir(), `uniq-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'x\nx\ny');
    await assert.rejects(
      async () => await applyEdits(filePath, [{ oldText: 'x', newText: 'z' }]),
      /not unique/i
    );
    await fs.unlink(filePath);
  });

  it('replaceAll replaces every occurrence', async () => {
    const filePath = path.join(os.tmpdir(), `uniq2-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'x\nx\ny');
    await applyEdits(filePath, [{ oldText: 'x', newText: 'z', replaceAll: true }]);
    const out = await fs.readFile(filePath, 'utf8');
    assert.equal(out, 'z\nz\ny');
    await fs.unlink(filePath);
  });

  it('applies a unique edit normally', async () => {
    const filePath = path.join(os.tmpdir(), `uniq3-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'x\nx\ny');
    await applyEdits(filePath, [{ oldText: 'y', newText: 'Y' }]);
    const out = await fs.readFile(filePath, 'utf8');
    assert.ok(out.endsWith('Y'));
    await fs.unlink(filePath);
  });
});

describe('read_text_file window + line numbers', () => {
  it('returns an offset/limit window', async () => {
    const filePath = path.join(os.tmpdir(), `read-win-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'l1\nl2\nl3\nl4');
    const out = await readTextFile(filePath, { offset: 2, limit: 2 });
    assert.equal(out, 'l2\nl3');
    await fs.unlink(filePath);
  });

  it('prefixes line numbers', async () => {
    const filePath = path.join(os.tmpdir(), `read-ln-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'l1\nl2\nl3');
    const out = await readTextFile(filePath, { offset: 2, limit: 1, lineNumbers: true });
    assert.equal(out, '2\tl2');
    await fs.unlink(filePath);
  });

  it('returns the file verbatim with no options', async () => {
    const filePath = path.join(os.tmpdir(), `read-raw-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'a\nb\n');
    const out = await readTextFile(filePath);
    assert.equal(out, 'a\nb\n');
    await fs.unlink(filePath);
  });
});

describe('codeSearch (ripgrep or fallback)', () => {
  it('finds matches regardless of engine', async () => {
    const dir = path.join(os.tmpdir(), `cs-${Date.now()}`);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'a.txt'), 'hello NEEDLE world\nother');
    const { engine, results } = await codeSearch(dir, 'NEEDLE');
    assert.ok(['ripgrep', 'js'].includes(engine));
    assert.ok(results.length >= 1);
    assert.ok(results[0].match.includes('NEEDLE'));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('caps results with maxResults', async () => {
    const dir = path.join(os.tmpdir(), `cs2-${Date.now()}`);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'a.txt'), Array.from({ length: 20 }, () => 'MATCH').join('\n'));
    const { results, truncated } = await codeSearch(dir, 'MATCH', { maxResults: 5 });
    assert.ok(results.length <= 5);
    assert.equal(truncated, true);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('moveFile', () => {
  it('moves a file', async () => {
    const src = path.join(os.tmpdir(), `mv-src-${Date.now()}.txt`);
    const dst = path.join(os.tmpdir(), `mv-dst-${Date.now()}.txt`);
    await fs.writeFile(src, 'movable');
    await moveFile(src, dst);
    const out = await fs.readFile(dst, 'utf8');
    assert.equal(out, 'movable');
    await assert.rejects(async () => await fs.access(src));
    await fs.unlink(dst);
  });
});

describe('directory_tree caps', () => {
  it('skips default-excluded dirs and respects maxDepth/maxEntries', async () => {
    const dir = path.join(os.tmpdir(), `tree-${Date.now()}`);
    await fs.mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(dir, 'src', 'deep'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'a.txt'), '1');
    await fs.writeFile(path.join(dir, 'node_modules', 'pkg', 'x.txt'), '1');

    const tree = await getDirectoryTree(dir);
    const top = (tree.children || []).map((c) => c.name);
    assert.ok(!top.includes('node_modules'), 'node_modules must be skipped');
    assert.ok(top.includes('src'));

    const shallow = await getDirectoryTree(dir, { maxDepth: 1 });
    const src = (shallow.children || []).find((c) => c.name === 'src');
    assert.equal(src.truncated, true, 'src should be truncated at maxDepth 1');

    const capped = await getDirectoryTree(dir, { maxEntries: 1 });
    assert.ok(JSON.stringify(capped).includes('"truncated":true'), 'tree should be truncated with maxEntries 1');
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('apply_patch', () => {
  it('applies a unified diff and supports dryRun', async () => {
    const dir = path.join(os.tmpdir(), `patch-${Date.now()}`);
    await fs.mkdir(dir);
    const f = path.join(dir, 'a.txt');
    await fs.writeFile(f, 'a\nb\nc\n');
    const patch = createTwoFilesPatch('a.txt', 'a.txt', 'a\nb\nc\n', 'a\nB\nc\n');

    const dry = await applyUnifiedPatch(patch, { cwd: dir, dryRun: true });
    assert.equal(dry[0].status, 'modified');
    assert.equal(await fs.readFile(f, 'utf8'), 'a\nb\nc\n', 'dryRun must not write');

    const real = await applyUnifiedPatch(patch, { cwd: dir });
    assert.equal(real[0].status, 'modified');
    assert.equal(await fs.readFile(f, 'utf8'), 'a\nB\nc\n');
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('is atomic: a failing file aborts the whole patch', async () => {
    const dir = path.join(os.tmpdir(), `patch2-${Date.now()}`);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'a.txt'), 'a\nb\nc\n');
    const good = createTwoFilesPatch('a.txt', 'a.txt', 'a\nb\nc\n', 'a\nB\nc\n');
    const bad = createTwoFilesPatch('b.txt', 'b.txt', 'WRONG\n', 'RIGHT\n'); // b.txt missing/mismatch
    const results = await applyUnifiedPatch(good + bad, { cwd: dir });
    const statuses = results.map((r) => r.status);
    assert.ok(statuses.includes('failed'));
    assert.ok(statuses.includes('skipped'));
    assert.equal(await fs.readFile(path.join(dir, 'a.txt'), 'utf8'), 'a\nb\nc\n', 'must not write when another file fails');
    await fs.rm(dir, { recursive: true, force: true });
  });
});