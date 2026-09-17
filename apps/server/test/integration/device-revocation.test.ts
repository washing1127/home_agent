import { expect,test } from 'vitest';
import { createRateLimiter } from '../../src/bootstrap/rate-limit';
test('rate limiter rejects requests after the configured fixed-window budget',()=>{let now=0;const limit=createRateLimiter(2,1000,()=>now);limit('device');limit('device');expect(()=>limit('device')).toThrowError(/请求过于频繁/);now=1000;expect(()=>limit('device')).not.toThrow();});
