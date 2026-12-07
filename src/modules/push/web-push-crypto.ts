import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STORE_DIR, WEB_PUSH_SUBJECT } from '../../config.js';
import { logger } from '../../logger.js';

const DOCKER_SECRET_PATH = '/run/secrets/web_push_vapid_private_key';
const RECORD_SIZE = 4096;
const PUBLIC_KEY_LENGTH = 65;
/** Largest plaintext that keeps the whole request body within the 4096 bytes push services accept (RFC 8030). */
const MAX_PLAINTEXT_LENGTH = 3993;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;

interface LoadedVapidKey {
  privateKey: KeyObject;
  publicKey: string;
}

/** Null until `ensureWebPushVapidKey` loaded a valid key; stays null if it failed. */
let vapidKey: LoadedVapidKey | null = null;

export interface WebPushKeyLocations {
  dockerSecretPath?: string;
  storeDir?: string;
}

function resolveVapidKeyPath(options: WebPushKeyLocations): string {
  const dockerSecretPath = options.dockerSecretPath ?? DOCKER_SECRET_PATH;
  if (fs.existsSync(dockerSecretPath)) return dockerSecretPath;
  return path.join(
    options.storeDir ?? STORE_DIR,
    'secrets',
    'web_push_vapid_private_key',
  );
}

function uncompressedPublicKey(privateKey: KeyObject): Buffer {
  const { x, y } = createPublicKey(privateKey).export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(x!, 'base64url'),
    Buffer.from(y!, 'base64url'),
  ]);
}

/**
 * Create the P-256 sender key when neither the Docker secret nor the
 * persisted key exists, then load it. An existing key is never replaced.
 * A key that cannot be created, read or is not a P-256 private key leaves
 * Web Push disabled for this process; boot continues.
 */
export function ensureWebPushVapidKey(
  options: WebPushKeyLocations = {},
): 'created' | 'existing' | 'disabled' {
  vapidKey = null;
  const keyPath = resolveVapidKeyPath(options);
  let result: 'created' | 'existing' = 'existing';
  try {
    if (!fs.existsSync(keyPath)) {
      fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
      const pem = generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
      }).privateKey.export({ format: 'pem', type: 'pkcs8' });
      try {
        fs.writeFileSync(keyPath, pem, { flag: 'wx', mode: 0o600 });
        result = 'created';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    const privateKey = createPrivateKey(fs.readFileSync(keyPath));
    if (
      privateKey.asymmetricKeyType !== 'ec' ||
      privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
    ) {
      throw new Error('not a P-256 private key');
    }
    vapidKey = {
      privateKey,
      publicKey: uncompressedPublicKey(privateKey).toString('base64url'),
    };
    return result;
  } catch (err) {
    logger.error(
      { err, path: keyPath },
      'Web Push key unusable; Web Push disabled',
    );
    return 'disabled';
  }
}

/** True once a valid sender key is loaded. */
export function isWebPushKeyLoaded(): boolean {
  return vapidKey !== null;
}

/** The browser's `applicationServerKey`: base64url of the 65-byte uncompressed point. */
export function getWebPushPublicKey(): string | null {
  return vapidKey?.publicKey ?? null;
}

function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number,
): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, info, length));
}

/**
 * RFC 8291 `aes128gcm` request body for one browser subscription. `salt` and
 * `senderPrivateKey` (raw 32-byte P-256 scalar) exist only so a test can
 * reproduce the RFC example; production calls leave both out.
 */
export function encryptWebPushPayload(input: {
  plaintext: Uint8Array;
  uaPublic: Uint8Array;
  authSecret: Uint8Array;
  salt?: Uint8Array;
  senderPrivateKey?: Uint8Array;
}): Buffer {
  const { plaintext, uaPublic, authSecret } = input;
  if (plaintext.length > MAX_PLAINTEXT_LENGTH) {
    throw new Error('Web Push plaintext is too long');
  }
  if (uaPublic.length !== PUBLIC_KEY_LENGTH || uaPublic[0] !== 0x04) {
    throw new Error('Web Push subscription key must be an uncompressed point');
  }
  if (authSecret.length !== 16) {
    throw new Error('Web Push auth secret must be 16 bytes');
  }
  const salt = input.salt ?? randomBytes(16);

  const sender = createECDH('prime256v1');
  if (input.senderPrivateKey) sender.setPrivateKey(input.senderPrivateKey);
  else sender.generateKeys();
  const senderPublic = sender.getPublicKey();
  let sharedSecret: Buffer;
  try {
    sharedSecret = sender.computeSecret(uaPublic);
  } catch {
    throw new Error('Web Push subscription key is not a point on P-256');
  }

  const ikm = hkdf(
    authSecret,
    sharedSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, senderPublic]),
    32,
  );
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(16 + 4 + 1);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = senderPublic.length;
  return Buffer.concat([header, senderPublic, ciphertext]);
}

/** RFC 8292 `Authorization` header value (`vapid t=<jwt>, k=<public key>`). */
export function buildVapidAuthorization(input: {
  audience: string;
  now: Date;
}): string {
  if (!vapidKey || !WEB_PUSH_SUBJECT) {
    throw new Error('Web Push is not enabled');
  }
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const signingInput = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({
    aud: input.audience,
    exp: Math.floor(input.now.getTime() / 1000) + VAPID_LIFETIME_SECONDS,
    sub: WEB_PUSH_SUBJECT,
  })}`;
  const signature = sign('sha256', Buffer.from(signingInput), {
    key: vapidKey.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `vapid t=${signingInput}.${signature}, k=${vapidKey.publicKey}`;
}
