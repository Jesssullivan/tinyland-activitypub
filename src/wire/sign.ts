import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { Activity } from '../types/activitystreams.js';
import { buildSignatureStringForSigning, generateDigest } from '../utils/signatureInput.js';

export interface PostOptions {
  /** A delivery worker must resolve and authorize the inbox before sending. */
  inbox: string;
  signedAt: Date | string;
  /** Return the raw RSA PKCS#1 v1.5 SHA-256 signature. The key stays in host custody. */
  sign: (input: Uint8Array) => Uint8Array | Promise<Uint8Array>;
}

export function instant(input: string | Date): string {
  if (!(input instanceof Date) &&
    (typeof input !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(input))) {
    throw new Error('Expected a timestamp with a timezone');
  }
  return new Date(input).toISOString();
}

export function httpsUrl(input: string): URL {
  if (typeof input !== 'string' || !URL.canParse(input)) throw new Error('Invalid URL');
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || input.includes('#') ||
      url.href !== input && url.origin !== input) throw new Error('Expected a canonical HTTPS URL');
  return url;
}

export function actorKey(pem: string): KeyObject {
  // createPublicKey also accepts private keys. Never copy a caller's PEM into discovery.
  if (typeof pem !== 'string' || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('Expected a public key in SPKI PEM format');
  }
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('Expected an RSA public key of at least 2048 bits');
  }
  return key;
}

/** The host controls network access. Return a single-use request with no redirect handling. */
export async function preparePost(
  activity: Activity, keyId: string, key: KeyObject, { inbox, signedAt, sign }: PostOptions,
): Promise<Request> {
  const url = httpsUrl(inbox);
  const body = JSON.stringify(activity);
  const headers = {
    host: url.host,
    date: new Date(instant(signedAt)).toUTCString(),
    'content-type': 'application/activity+json',
    digest: generateDigest(body),
  };
  const names = ['(request-target)', 'host', 'date', 'digest'];
  const input = Buffer.from(buildSignatureStringForSigning('POST', url, names, headers));
  const signature = Buffer.from(await sign(Buffer.from(input)));
  if (!verify('RSA-SHA256', input, key, signature)) throw new Error('Actor signature mismatch');
  return new Request(url, {
    method: 'POST', redirect: 'error', body,
    headers: {
      ...headers,
      signature: [
        `keyId="${keyId}"`, 'algorithm="rsa-sha256"',
        `headers="${names.join(' ')}"`, `signature="${signature.toString('base64')}"`,
      ].join(','),
    },
  });
}
