import { afterAll, describe, expect, test } from 'bun:test';
import { createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// config.ts reads this at import time. This file runs in its own Bun process
// (see scripts/test-file-groups.sh).
process.env.WEB_PUSH_SUBJECT = 'mailto:ops@example.com';

const {
  buildVapidAuthorization,
  encryptWebPushPayload,
  ensureWebPushVapidKey,
  getWebPushPublicKey,
} = await import('./web-push-crypto.js');

const b64 = (value: string) => Buffer.from(value, 'base64url');

// RFC 8291 section 5 / appendix A.
const rfc = {
  plaintext: Buffer.from('When I grow up, I want to be a watermelon'),
  senderPrivateKey: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
  uaPublic: b64(
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  ),
  salt: b64('DGv6ra1nlYgDCS1FRnbzlw'),
  authSecret: b64('BTBZMqHH6r4Tts7J_aSIgg'),
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const tmpDirs: string[] = [];
function tempStore(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-push-crypto-'));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('encryptWebPushPayload', () => {
  test('reproduces the RFC 8291 example', () => {
    const body = encryptWebPushPayload(rfc);
    expect(body.length).toBe(144);
    expect(body.toString('base64url')).toBe(rfc.body);
  });

  test('rejects oversize plaintext, bad subscription keys and bad auth secrets', () => {
    const base = {
      plaintext: rfc.plaintext,
      uaPublic: rfc.uaPublic,
      authSecret: rfc.authSecret,
    };
    expect(() =>
      encryptWebPushPayload({ ...base, plaintext: Buffer.alloc(3994) }),
    ).toThrow();
    expect(
      encryptWebPushPayload({ ...base, plaintext: Buffer.alloc(3993) }).length,
    ).toBe(4096);
    expect(() =>
      encryptWebPushPayload({ ...base, uaPublic: rfc.uaPublic.subarray(1) }),
    ).toThrow();
    expect(() =>
      encryptWebPushPayload({
        ...base,
        uaPublic: Buffer.concat([
          Buffer.from([0x02]),
          rfc.uaPublic.subarray(1),
        ]),
      }),
    ).toThrow();
    const offCurve = Buffer.from(rfc.uaPublic);
    offCurve[64] ^= 1;
    expect(() =>
      encryptWebPushPayload({ ...base, uaPublic: offCurve }),
    ).toThrow();
    expect(() =>
      encryptWebPushPayload({ ...base, authSecret: Buffer.alloc(15) }),
    ).toThrow();
  });
});

describe('web push key and authorization', () => {
  test('creates the key once and never replaces it', () => {
    const storeDir = tempStore();
    const options = { storeDir, dockerSecretPath: path.join(storeDir, 'none') };
    const keyPath = path.join(
      storeDir,
      'secrets',
      'web_push_vapid_private_key',
    );
    expect(ensureWebPushVapidKey(options)).toBe('created');
    const first = fs.readFileSync(keyPath);
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    expect(ensureWebPushVapidKey(options)).toBe('existing');
    expect(fs.readFileSync(keyPath).equals(first)).toBe(true);
  });

  test('a key that is not a P-256 private key disables Web Push', () => {
    const storeDir = tempStore();
    const options = { storeDir, dockerSecretPath: path.join(storeDir, 'none') };
    fs.mkdirSync(path.join(storeDir, 'secrets'));
    fs.writeFileSync(
      path.join(storeDir, 'secrets', 'web_push_vapid_private_key'),
      'garbage',
    );
    expect(ensureWebPushVapidKey(options)).toBe('disabled');
    expect(getWebPushPublicKey()).toBeNull();
    expect(() =>
      buildVapidAuthorization({
        audience: 'https://push.example',
        now: new Date(),
      }),
    ).toThrow();
  });

  test('signs an ES256 JWT that verifies with the public key', () => {
    const storeDir = tempStore();
    ensureWebPushVapidKey({
      storeDir,
      dockerSecretPath: path.join(storeDir, 'none'),
    });
    const publicKey = getWebPushPublicKey()!;
    expect(b64(publicKey).length).toBe(65);

    const now = new Date('2026-11-24T10:00:00Z');
    const header = buildVapidAuthorization({
      audience: 'https://push.example',
      now,
    });
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(
      header,
    );
    expect(match).not.toBeNull();
    const [, h, c, s, k] = match!;
    expect(k).toBe(publicKey);
    expect(JSON.parse(b64(h!).toString())).toEqual({
      typ: 'JWT',
      alg: 'ES256',
    });
    expect(JSON.parse(b64(c!).toString())).toEqual({
      aud: 'https://push.example',
      exp: now.getTime() / 1000 + 12 * 3600,
      sub: 'mailto:ops@example.com',
    });
    const raw = b64(publicKey);
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: raw.subarray(1, 33).toString('base64url'),
        y: raw.subarray(33).toString('base64url'),
      },
      format: 'jwk',
    });
    expect(b64(s!).length).toBe(64);
    expect(
      verify(
        'sha256',
        Buffer.from(`${h}.${c}`),
        { key, dsaEncoding: 'ieee-p1363' },
        b64(s!),
      ),
    ).toBe(true);
  });
});
