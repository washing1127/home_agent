import { describe, expect, test } from 'vitest';
import { validateTestDatabaseUrl } from '../src/postgres';

describe('test database safety', () => {
  test.each([
    'postgresql://u:p@example.com/health_test',
    'postgresql://u:p@127.0.0.1/health',
    'postgresql://u:p@localhost/health_test?host=example.com',
    'https://localhost/health_test',
    'postgresql://u:p@127.0.0.1/health_test?options=-csearch_path=private',
  ])('rejects unsafe URL %s before connecting', (url) => {
    expect(() => validateTestDatabaseUrl(url)).toThrow();
  });
  test.each(['localhost', '127.0.0.1', '[::1]'])('accepts loopback %s', (host) => {
    expect(validateTestDatabaseUrl(`postgresql://u:p@${host}/health_test`)).toContain('/health_test');
  });
});
