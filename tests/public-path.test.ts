import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { AP_ID_PATTERN, isInboxContentType, PUBLIC_PATH } from '../src/public-path.js';

const digest = 'a49d'.repeat(16);
const id = '0_Aa-bBcCdDeEfFg';

describe('public path boundary', () => {
  it('offers a dedicated entry point without the signing adapter', async () => {
    const manifest = JSON.parse(await readFile('package.json', 'utf8'));
    expect(manifest.exports['./public-path']).toEqual({
      types: './dist/public-path.d.ts', import: './dist/public-path.js',
    });
  });

  it('accepts the discovery, projection, actor, object, inbox and media paths', () => {
    expect(AP_ID_PATTERN.test(id)).toBe(true);
    for (const path of [
      '/.well-known/webfinger', '/.well-known/host-meta', '/.well-known/nodeinfo',
      '/nodeinfo/2.1', '/inbox', '/media/' + digest, '/ap/objects/' + id,
      '/ap/actors/' + id.repeat(4), '/ap/actors/' + id,
      ...['inbox', 'outbox', 'following', 'followers'].map(tail => '/ap/actors/' + id + '/' + tail),
      ...[2, 3].flatMap(v => [
        '/projection/v' + v + '/blog-1/head.json',
        '/projection/v' + v + '/blog-1/manifests/' + digest + '.json',
        '/projection/v' + v + '/blog-1/manifests/' + digest + '.sig',
        '/projection/v' + v + '/blobs/sha256/' + digest,
      ]),
    ]) {
      expect(PUBLIC_PATH.test(path), path).toBe(true);
      for (const suffix of ['/', '?q=test', '#frag', '/..', '/admin', '%2f']) {
        expect(PUBLIC_PATH.test(path + suffix), path + suffix).toBe(false);
      }
    }
  });

  it('refuses other segments, encoded aliases, invalid ID lengths and malformed hashes', () => {
    for (const path of [
      '', '/', '/healthz', '/_app/', '/desk', '/sign-in', '//inbox', '/%69nbox', '/a/../inbox',
      '/.well-known/webfinger?resource=acct:test@example.invalid', '/.well-known/nodeinfo.json',
      '/nodeinfo/2.0', '/ap/actors/brand/notices', '/ap/objects/' + id + '/inbox',
      '/ap/actors/' + id + '/objects/' + id, '/ap/actors/' + id + '/liked', '/ap/actors/' + id + '/featured',
      '/ap/actors/' + id.slice(1), '/ap/objects/' + id.repeat(4) + 'x', '/ap/actors/' + id + '.',
      '/media/' + digest.toUpperCase(), '/media/' + digest.slice(1), '/media/' + digest + '0',
      '/media/' + digest + '.jpg', '/media/' + 'g'.repeat(64), '/notices/photo/' + digest + '/960.jpg',
      '/projection/v4/blog/head.json', '/projection/v3/Blog/head.json', '/projection/v2/blog/headXjson',
      '/projection/v3/blog/manifests/' + digest + '.xml', '/projection/v3/blobs/sha1/' + digest,
    ]) expect(PUBLIC_PATH.test(path), path).toBe(false);
  });

  it('matches the inbox media type separately from the path and signature', () => {
    for (const type of [
      'application/activity+json', ' Application/Activity+JSON ; charset=utf-8', 'application/ld+json',
      'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
    ]) expect(isInboxContentType(type)).toBe(true);
    for (const type of [
      null, undefined, '', 'application/json', 'text/plain', 'application/activity+jsonx',
      'application/activity+json, application/json', 'text/html; type=application/ld+json',
    ]) expect(isInboxContentType(type)).toBe(false);
  });
});
