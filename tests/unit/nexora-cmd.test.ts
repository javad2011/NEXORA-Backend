import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

describe('nexora-cmd.sh', () => {
  it('rejects an executor device id that is not a UUID', () => {
    const home = mkdtempSync(join(tmpdir(), 'nexora-'));
    try {
      const dir = join(home, '.nexora');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'device_token'), 'A'.repeat(43));
      writeFileSync(join(dir, 'executor_device_id'), 'android-d22ea3e4-99e6-4d5b-b506-e75a60b327c9');

      let status = 0;
      let output = '';
      try {
        execFileSync('bash', [join(process.cwd(), 'scripts', 'nexora-cmd.sh'), 'echo test'], {
          env: { ...process.env, HOME: home },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        const e = error as { status?: number; stdout?: string; stderr?: string };
        status = e.status ?? 1;
        output = `${e.stdout ?? ''}${e.stderr ?? ''}`;
      }

      expect(status).toBe(1);
      expect(output).toContain('executor device ID is not a valid UUID');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
