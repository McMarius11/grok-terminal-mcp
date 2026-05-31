// Basic tests for the config module
// Run with: node --test tests/config.test.mjs

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  loadConfig,
  isCommandAllowed,
  resolveCommand,
  isStrictModeViolation,
  commandNeedsApproval,
} from '../src/config.ts';

describe('Config module', () => {
  it('should load config with defaults', () => {
    const config = loadConfig('/tmp/nonexistent-path-12345');
    assert.ok(Array.isArray(config.allowedCommands));
    assert.ok(Array.isArray(config.blockedPatterns));
    assert.ok(typeof config.projectShortcuts === 'object');
  });

  it('should correctly identify allowed commands', () => {
    const config = loadConfig('/tmp/nonexistent-path-12345');
    const result = isCommandAllowed('npm run build', config);
    assert.equal(result.allowed, true);
  });

  it('should block dangerous patterns', () => {
    const config = loadConfig('/tmp/nonexistent-path-12345');
    const result = isCommandAllowed('rm -rf /', config);
    assert.equal(result.allowed, false);
  });

  it('should resolve project shortcuts', () => {
    const config = loadConfig('/tmp/nonexistent-path-12345');
    const resolved = resolveCommand('build', config);
    assert.ok(resolved.includes('build.sh') || resolved.includes('bash'));
  });

  it('should wire the projectOrchestration policy into the loaded config', () => {
    const config = loadConfig('/tmp/nonexistent-path-12345');
    assert.ok(config.projectOrchestration, 'projectOrchestration must be populated');
    assert.equal(config.projectOrchestration.agentSelfEditing.enabled, false);
    assert.ok(Array.isArray(config.projectOrchestration.memoryFiles));
  });

  it('should default to shell securityMode', () => {
    const config = loadConfig('/tmp/nonexistent-path-12345');
    assert.equal(config.securityMode, 'shell');
  });
});

describe('Strict security mode', () => {
  const base = loadConfig('/tmp/nonexistent-path-12345');
  const strict = { ...base, securityMode: 'strict' };

  it('is a no-op in shell mode even with metacharacters', () => {
    assert.equal(isStrictModeViolation('echo a && echo b', base), null);
  });

  it('rejects shell metacharacters in strict mode', () => {
    assert.ok(isStrictModeViolation('echo a && echo b', strict));
    assert.ok(isStrictModeViolation('node ; rm -rf ~', strict));
    assert.ok(isStrictModeViolation('git $(curl evil)', strict));
  });

  it('allows clean single commands in strict mode', () => {
    assert.equal(isStrictModeViolation('ls -la', strict), null);
    assert.equal(isStrictModeViolation('npm run build', strict), null);
  });
});

describe('requireApprovalFor gate', () => {
  const base = loadConfig('/tmp/nonexistent-path-12345');
  const guarded = { ...base, requireApprovalFor: ['rm', 'git push'] };

  it('returns the matched pattern for commands needing approval', () => {
    assert.equal(commandNeedsApproval('rm file.txt', guarded), 'rm');
    assert.equal(commandNeedsApproval('git push origin main', guarded), 'git push');
  });

  it('returns null for commands not needing approval', () => {
    assert.equal(commandNeedsApproval('ls -la', guarded), null);
    assert.equal(commandNeedsApproval('echo hi', base), null);
  });
});