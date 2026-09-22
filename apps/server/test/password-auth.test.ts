import { describe, expect, test, vi } from 'vitest';
import { hashPassword, normalizeUsername, verifyPassword, verifyPasswordWithDummy } from '../src/modules/auth/password';

describe('password credentials', () => {
  test('normalizes only valid ASCII usernames', () => {
    expect(normalizeUsername('  Alice_01 ')).toBe('alice_01');
    for (const value of ['ab', '1alice', 'álîce', 'a b', `a${'b'.repeat(32)}`]) expect(() => normalizeUsername(value)).toThrow('INVALID_USERNAME');
  });

  test('writes and strictly verifies the fixed scrypt PHC profile', async () => {
    const phc = await hashPassword('fictional-password');
    expect(phc).toMatch(/^\$scrypt\$ln=16,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    await expect(verifyPassword('fictional-password', phc)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password', phc)).resolves.toBe(false);
    await expect(verifyPassword('fictional-password', phc.replace('ln=16', 'ln=15'))).resolves.toBe(false);
  });

  test('unknown users still execute the dummy scrypt verifier', async () => {
    const observed = vi.fn();
    await expect(verifyPasswordWithDummy('unknown-password', undefined, observed)).resolves.toBe(false);
    expect(observed).toHaveBeenCalledOnce();
  });
});
