import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  createOrganizationWire, deriveActorToken, PUBLIC_PATH,
  type NoticeDelivery, type OrganizationWireOptions, type PublishedNotice,
} from '../src/wire/index.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const options = {
  installationId: 'group.example:publication:1',
  handle: '@notices@group.example',
  origin: 'https://social.group.example',
  siteOrigin: 'https://members.group.example',
  profile: 'https://group.example/',
  name: 'Community association',
  summary: 'Meetings & <updates>',
  publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
};
const wire = createOrganizationWire(options);
const token = 'myIvjLUiN67taI4cBQdg6U01pJVlA8EJhVQwM94vmHw';
const actorId = options.origin + '/ap/actors/' + token;
const noticeId = 'b851c55a-d60c-41fd-887a-e3c999b04c6d';
const url = options.siteOrigin + '/notices/' + noticeId;
const item = {
  title: 'Music & <friends>', body: 'An evening.\n<script>not markup</script>', date: '2026-06-20',
  postedAt: '2026-06-19T12:00:00.000Z', url,
  photo: { url: options.siteOrigin + '/photo/960.jpg', width: 960, height: 640, alt: 'A piano' },
  event: {
    start: '2026-06-20T15:00:00.000Z', end: null, place: 'Room <1>', calendarUrl: url + '/event.ics',
  },
};
const create: NoticeDelivery = {
  channel: 'activitypub', actor: options.handle, operation: 'Create', revision: 3,
  key: 'local-job-id', noticeId, url, item,
};
const releasedAt = '2026-06-19T12:10:00.000Z';
const created = wire.project(create, { releasedAt });
const update: NoticeDelivery = { ...create, operation: 'Update', revision: 5, item: { ...item, body: 'Doors open.' } };
const updated = wire.project(update, { previous: created, releasedAt: '2026-06-19T12:24:00.000Z' });
const remove: NoticeDelivery = {
  channel: 'activitypub', actor: options.handle, operation: 'Delete', revision: 6,
  key: 'local-remove-id', noticeId, url,
};
const deleted = wire.project(remove, { previous: updated, releasedAt: '2026-06-19T12:24:03.000Z' });
const post = {
  inbox: 'https://remote.example:8443/inbox?queue=1',
  signedAt: new Date('2026-06-19T12:26:00Z'),
  sign: (input: Uint8Array) => sign('RSA-SHA256', input, privateKey),
};

describe('organization discovery', () => {
  it('ships a dedicated subpath', async () => {
    const manifest = JSON.parse(await readFile('package.json', 'utf8'));
    expect(manifest.exports['./wire']).toEqual({ types: './dist/wire/index.d.ts', import: './dist/wire/index.js' });
  });

  it('binds the account domain and actor origin to one key owner', () => {
    const actor = wire.actor();
    expect(actor).toMatchObject({
      id: actorId, type: 'Organization', name: options.name, url: options.profile, preferredUsername: 'notices',
      inbox: actorId + '/inbox', outbox: actorId + '/outbox', summary: 'Meetings &amp; &lt;updates&gt;',
      publicKey: { id: actorId + '#main-key', owner: actorId, publicKeyPem: options.publicKeyPem },
    });
    const resource = 'acct:notices@group.example';
    for (const query of [resource, 'acct:notices@social.group.example', actor.id]) {
      const result = wire.webfinger(query);
      expect(result?.subject).toBe(resource);
      expect(result?.links[0]).toEqual({ rel: 'self', type: 'application/activity+json', href: actorId });
    }
    expect(wire.webfinger('acct:notices@elsewhere.example')).toBeNull();
    expect(wire.webfinger('acct:admin@group.example')).toBeNull();
    expect(wire.webfinger('acct:notices@group.example.attacker.example')).toBeNull();
  });

  it('keeps the same opaque IDs through key rotation and account edits', () => {
    const { installationId, ...base } = options;
    expect(deriveActorToken(installationId)).toBe(token);
    const rotated = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const renamed = createOrganizationWire({
      ...options, handle: '@updates@group.example', name: 'News', summary: 'Renamed',
      profile: 'https://group.example/updates',
      publicKeyPem: rotated.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    });
    const allocated = createOrganizationWire({ ...base, actorToken: token });
    for (const other of [renamed, allocated]) {
      expect(other.actor().id).toBe(actorId);
      expect(other.objectId(noticeId)).toBe(wire.objectId(noticeId));
      expect(other.objectToken(noticeId)).toBe(wire.objectToken(noticeId));
    }
    expect(renamed.webfinger('acct:notices@group.example')).toBeNull();
    expect(renamed.webfinger('acct:updates@group.example')?.links[0].href).toBe(actorId);
    const separate = createOrganizationWire({ ...base, actorToken: 'a'.repeat(16) });
    expect(separate.actor().id).not.toBe(actorId);
    expect(separate.objectId(noticeId)).not.toBe(wire.objectId(noticeId));
    expect(wire.objectId(noticeId)).toBe(options.origin + '/ap/objects/' + wire.objectToken(noticeId));
    expect(wire.objectId(noticeId)).not.toContain(noticeId);
    expect(() => wire.objectId('../bad')).toThrow();
    for (const patch of [
      {}, { installationId: '' }, { installationId: ' test' }, { actorToken: token, installationId },
      { actorToken: 'a'.repeat(15) }, { actorToken: 'a'.repeat(65) }, { actorToken: 'a'.repeat(16) + '/' },
    ]) expect(() => createOrganizationWire({ ...base, ...patch } as OrganizationWireOptions)).toThrow();
  });

  it('uses the exact public actor and object routes for every local ActivityPub identifier', () => {
    const actor = wire.actor();
    for (const uri of [
      actor.id, actor.inbox, actor.outbox, actor.followers, actor.following, actor.publicKey.id,
      wire.objectId(noticeId), wire.activity(created).id, wire.activity(updated).id, wire.activity(deleted).id,
    ]) expect(PUBLIC_PATH.test(new URL(uri).pathname)).toBe(true);
  });

  it('isolates configuration and rejects malformed identities and private keys', () => {
    const other = createOrganizationWire({ ...options, origin: 'https://other.example' });
    expect(() => other.activity(created)).toThrow();
    expect(other.actor().id).not.toEqual(wire.actor().id);
    for (const patch of [
      { handle: '@user/other@group.example' }, { origin: 'https://user@group.example' },
      { origin: 'https://group.example/path' }, { siteOrigin: 'http://members.group.example' },
      { profile: 'https://group.example/?token=private' },
      { publicKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() },
    ]) expect(() => createOrganizationWire({ ...options, ...patch })).toThrow();
  });
});

describe('current public copy', () => {
  it('serves nothing before transfer and refuses private commands, list copies and wrong actors', async () => {
    const missing = wire.object(null);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('');
    expect(wire.outbox([]).orderedItems).toEqual([]);
    for (const event of [
      { type: 'write', input: item }, item, { ...create, status: 'held' },
      { ...create, channel: 'list' }, { ...create, actor: '@other@group.example' },
      { ...create, item: { ...item, authorPersonId: 'secret' } },
      { ...create, item: { ...item, demo: true } },
      { ...create, url: 'https://elsewhere.example/' },
      { ...create, noticeId: '../outbox' },
    ]) expect(() => wire.project(event as NoticeDelivery, { releasedAt })).toThrow();
    expect(() => wire.object(create as unknown as PublishedNotice)).toThrow();
    expect(() => wire.project(create, { releasedAt: '2026-06-19T11:58:00Z' })).toThrow();
  });

  it('renders escaped text, a canonical link, a described photo and a calendar link', async () => {
    const response = wire.object(created);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/activity+json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const note = await response.json();
    expect(note).toMatchObject({
      id: wire.objectId(noticeId), type: 'Note', attributedTo: actorId, published: releasedAt, url,
      to: ['https://www.w3.org/ns/activitystreams#Public'], cc: [actorId + '/followers'],
      attachment: [{ type: 'Image', mediaType: 'image/jpeg', name: 'A piano', url: item.photo.url, width: 960, height: 640 }],
    });
    expect(note.content).toContain(`<a href="${url}">Music &amp; &lt;friends&gt;</a>`);
    expect(note.content).toContain('<br>&lt;script&gt;');
    expect(note.content).toContain('Room &lt;1&gt;');
    expect(note.content).toContain(item.event.calendarUrl);
    expect(note).not.toHaveProperty('summary');
    expect(JSON.stringify(wire.activity(created))).not.toContain('local-job-id');
    expect(JSON.stringify(wire.outbox([created]))).not.toContain('revision');
  });

  it('rejects off-site media, query strings, unrecognized formats and missing alt text', () => {
    for (const photo of [
      { ...item.photo, url: 'https://elsewhere.example/960.jpg' },
      { ...item.photo, url: item.photo.url + '?token=secret' },
      { ...item.photo, url: url + '/unknown.svg' },
      { ...item.photo, alt: '  ' }, { ...item.photo, width: 0 },
    ]) expect(() => wire.project({ ...create, item: { ...item, photo } }, { releasedAt })).toThrow();
  });

  it('keeps object ids stable across revisions, omits stale copies and never restores a tombstone', async () => {
    const first = wire.activity(created);
    const next = wire.activity(updated);
    expect(first).toEqual(wire.activity(wire.project(create, { releasedAt })));
    expect(first.id).not.toBe(next.id);
    expect(next).toMatchObject({
      type: 'Update', object: { id: first.object.id, published: releasedAt, updated: updated.releasedAt },
    });
    expect(wire.outbox([updated])).toMatchObject({ totalItems: 1, orderedItems: [next] });
    expect(JSON.stringify(next)).not.toContain('An evening');
    expect(() => wire.outbox([created, deleted])).toThrow();
    expect(wire.outbox([deleted]).totalItems).toBe(0);
    expect(wire.activity(deleted).type).toBe('Delete');
    const gone = wire.object(deleted);
    expect(gone.status).toBe(410);
    expect(await gone.json()).toEqual({
      '@context': 'https://www.w3.org/ns/activitystreams', id: first.object.id,
      type: 'Tombstone', formerType: 'Note', deleted: deleted.releasedAt,
    });
    for (const value of [deleted, wire.activity(deleted)]) {
      expect(JSON.stringify(value)).not.toMatch(/A piano|jpg|Music|Doors|event\.ics|local-remove-id/);
    }
    for (const [event, previous] of [
      [update, null], [remove, null], [create, created], [update, updated],
      [{ ...update, revision: 7 }, deleted], [{ ...remove, noticeId: 'wrong' }, created],
    ] as const) {
      expect(() => wire.project(event, { previous, releasedAt: post.signedAt })).toThrow();
    }
  });
});

describe('host-signed requests', () => {
  it('binds the exact body, query, host and date without performing network I/O', async () => {
    for (const row of [created, updated, deleted]) {
      const request = await wire.signedPost(row, post);
      expect(request.url).toBe(post.inbox);
      expect(request.method).toBe('POST');
      expect(request.redirect).toBe('error');
      const body = await request.text();
      expect(JSON.parse(body)).toEqual(wire.activity(row));
      const digest = 'SHA-256=' + createHash('sha256').update(body).digest('base64');
      expect(request.headers.get('digest')).toEqual(digest);
      const header = request.headers.get('signature')!;
      expect(header).toContain(`keyId="${actorId}#main-key"`);
      expect(header).toContain('headers="(request-target) host date digest"');
      const bytes = Buffer.from([
        '(request-target): post /inbox?queue=1', 'host: remote.example:8443',
        'date: ' + post.signedAt.toUTCString(), 'digest: ' + digest,
      ].join('\n'));
      expect(verify('RSA-SHA256', bytes, publicKey, Buffer.from(/signature="([^"]+)"/.exec(header)![1], 'base64'))).toBe(true);
    }
  });

  it('signs a distinct Create for a destination that missed the original Note', async () => {
    const correction = wire.activity(updated);
    const firstCopy = wire.activity(updated, { firstDelivery: true });
    expect(correction.type).toBe('Update');
    expect(firstCopy.type).toBe('Create');
    expect(firstCopy.object).toEqual(correction.object);
    expect(new Set([wire.activity(created).id, firstCopy.id, correction.id]).size).toBe(3);
    for (const [firstDelivery, expected] of [[false, correction], [true, firstCopy]] as const) {
      const inbox = firstDelivery ? 'https://second.example/inbox' : post.inbox;
      const request = await wire.signedPost(updated, { ...post, inbox, firstDelivery });
      expect(await request.json()).toEqual(expected);
      const retry = await wire.signedPost(updated, { ...post, inbox, firstDelivery, signedAt: new Date() });
      expect(await retry.json()).toEqual(expected);
    }
    expect(wire.outbox([updated]).orderedItems).toEqual([correction]);
    expect(wire.activity(created, { firstDelivery: true })).toEqual(wire.activity(created));
    expect(wire.activity(deleted, { firstDelivery: true })).toEqual(wire.activity(deleted));
    expect(await (await wire.signedPost(deleted, { ...post, firstDelivery: true })).json())
      .toEqual(wire.activity(deleted));
  });

  it('refuses a mismatched signer or unsafe URL syntax', async () => {
    await expect(wire.signedPost(created, { ...post, sign: () => Buffer.from('wrong') })).rejects.toThrow();
    for (const inbox of ['http://remote.example/', 'https://login@remote.example/', 'https://remote.example/#x']) {
      await expect(wire.signedPost(created, { ...post, inbox })).rejects.toThrow();
    }
  });

  it('addresses the approved follower only and never echoes arbitrary remote fields', async () => {
    const follow = {
      id: 'https://remote.example/follows/1', actor: 'https://remote.example/users/reader',
      object: actorId, type: 'Follow' as const, extra: 'ignore',
    };
    const accept = await (await wire.acceptFollow(follow, post)).json();
    expect(accept).toMatchObject({
      type: 'Accept', actor: actorId, to: [follow.actor],
      object: { type: 'Follow', actor: follow.actor, object: actorId, id: follow.id },
    });
    expect(accept.object).not.toHaveProperty('extra');
    expect(PUBLIC_PATH.test(new URL(accept.id).pathname)).toBe(true);
    expect((await (await wire.acceptFollow(follow, post)).json()).id).toEqual(accept.id);
    expect(() => wire.acceptFollow({ ...follow, object: 'https://elsewhere.example/other' }, post)).toThrow();
  });
});
