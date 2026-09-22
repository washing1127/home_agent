import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';
const OPTIONS = { N: 65_536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 } as const;
const DUMMY_PHC = '$scrypt$ln=16,r=8,p=1$BwcHBwcHBwcHBwcHBwcHBw$NM6yuTWHIQqcLVdnPFgZ_5E97F6PTipG0u0MyKrLYUA';
const USERNAME = /^[a-z][a-z0-9._-]{2,31}$/;

export function normalizeUsername(value: string): string {
  const normalized = value.trim().replace(/[A-Z]/g, character => character.toLowerCase());
  if (!USERNAME.test(normalized)) throw new Error('INVALID_USERNAME');
  return normalized;
}
const derive=(password:string,salt:Buffer)=>new Promise<Buffer>((resolve,reject)=>nodeScrypt(password,salt,32,OPTIONS,(error,key)=>error?reject(error):resolve(key)));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password,salt);
  return `$scrypt$ln=16,r=8,p=1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

function parse(phc: string): { salt: Buffer; expected: Buffer } | undefined {
  const match = /^\$scrypt\$ln=16,r=8,p=1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(phc);
  if (!match) return undefined;
  const salt = Buffer.from(match[1]!, 'base64url'), expected = Buffer.from(match[2]!, 'base64url');
  return salt.length === 16 && expected.length === 32 ? { salt, expected } : undefined;
}

export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const parsed = parse(phc);
  if (!parsed) return false;
  const actual = await derive(password,parsed.salt);
  return timingSafeEqual(actual, parsed.expected);
}

export async function verifyPasswordWithDummy(password: string, phc: string | undefined, observed?: () => void): Promise<boolean> {
  observed?.();
  return verifyPassword(password, phc ?? DUMMY_PHC);
}
