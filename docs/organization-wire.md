# Organization notices

The `./wire` subpath in [package.json](../package.json) serves a public
organization that has its own host, notice store and signing key. The host
authorizes every transfer. Use it only for a channel with public distribution
selected. The adapter never reads a feed to decide whether to publish.

## Identity

```ts
import { createOrganizationWire, deriveActorToken } from '@tummycrypt/tinyland-activitypub/wire';

const installationId = 'group.example:publication:1';
const wire = createOrganizationWire({
  installationId,
  handle: '@notices@group.example',
  origin: 'https://social.group.example',
  siteOrigin: 'https://members.group.example',
  profile: 'https://group.example/',
  name: 'Community association',
  publicKeyPem, // SPKI PEM from the host's RSA signer
});
const actor = wire.actor();
const actorToken = deriveActorToken(installationId);
```

Choose a permanent installation ID unique to this actor. The example yields
`myIvjLUiN67taI4cBQdg6U01pJVlA8EJhVQwM94vmHw`. If the host already
allocated a token, pass `actorToken` in place of `installationId`. Tokens
use 16 to 64 ASCII letters, digits, underscores or hyphens.
Rotating a key or changing the display name, profile or handle preserves
the token. Keep the social origin stable because it owns the actor URL.

Serve WebFinger at `/.well-known/webfinger` on both the account domain
`group.example` and the social origin `social.group.example`. Pass the decoded
resource to `wire.webfinger(resource)`. Return `application/jrd+json` or HTTP
404 for a missing match. Both hosts report `acct:notices@group.example`.
The social origin serves `/ap/actors/<actorToken>` as
`application/activity+json` and implements its inbox, outbox, followers and
following routes. The separate site origin serves notice pages and photos.

## Public paths

```ts
import { PUBLIC_PATH, isInboxContentType } from '@tummycrypt/tinyland-activitypub/public-path';

const rawPath = requestTarget.split('?', 1)[0];
const admitted = PUBLIC_PATH.test(rawPath);
```

The [path rule](../src/public-path.ts) matches the hub's raw paths. Split
off the query before testing. Do not decode or normalize paths first.
Retain the query for WebFinger and HTTP signature verification. Restrict
each host to the routes and methods it actually serves. A matching path
alone grants no access.

On an inbox POST use `isInboxContentType(request.headers.get('content-type'))`
before reading the body. It accepts `application/activity+json` and
`application/ld+json` with optional parameters. Bound the body size and
authenticate the request separately.

Index `wire.objectToken(noticeId)` with each current row. On
`/ap/objects/<token>` look up that exact token in the actor's store.
`wire.objectId(noticeId)` returns the complete public URL. Activity IDs
use fragments on the object URL so they need no extra public paths.

## Release

Use a trusted server clock. Inside the transaction that transfers one due
delivery, lock the current projection by actor and notice ID. Pass null for
its first release. Record the new row and the outbound jobs in that transaction.

```ts
if (event.channel === 'activitypub') {
  const row = wire.project(event, { releasedAt, previous });
  await saveCurrent(tx, row);
  await enqueue(tx, event.key, row.actorId, row.noticeId, row.revision);
}
```

The [input and current row types](../src/wire/notice.ts) keep the job key
out of public documents. The host checks approval, timing and consent before
calling `project`. A draft or ordinary site item cannot substitute for a due
delivery. An edit replaces the released text only when its own delivery is
due. A deletion replaces the row with a tombstone and removes the item.
Retain that row to reject stale retries. Apply withdrawals even while new
publication is paused.

| Request | Host response |
| --- | --- |
| Missing or held object | Return `wire.object(null)` for HTTP 404. |
| Published object | Return `wire.object(current)` for the one current Note. |
| Withdrawn object | Return `wire.object(tombstone)` for HTTP 410. |
| Actor outbox | Return `wire.outbox(currentRows)` as ActivityPub JSON with `Cache-Control: no-store`. |

Serve only current revisions. Remove access to withdrawn media on the site.
Prepared public photos require descriptions, positive dimensions and a JPEG,
PNG or WebP path on the site origin. Page, photo and calendar links must omit
credentials, fragments and query strings.

## Delivery

Before each attempt, check the current revision, follower state, moderation
and destination policy. Never send an obsolete job. Track attempts per
destination and process withdrawals for prior recipients.

If a correction supersedes an unsent original, set `firstDelivery` to true
for each destination that still needs a first copy. Pass the same current
row to every destination. New recipients get a Create and previous recipients
get an Update. Both carry the same revised Note with distinct activity IDs.
Keep each destination's choice on retries. Use
`wire.activity(current, { firstDelivery }).id` for that delivery.
The public outbox keeps the Update. A withdrawal always sends Delete.

```ts
const request = await wire.signedPost(current, {
  inbox, firstDelivery, signedAt: new Date(),
  sign: bytes => hostSigner.signRsaSha256(bytes),
});
await sendToApprovedInbox(request);
```

The signer returns raw RSA PKCS#1 v1.5 signature bytes. The adapter verifies
them against the advertised key and returns a Request. Send its original body
and headers. The host must restrict DNS and network destinations at connection
time, reject redirects and bound each request.

Authenticate inbound signatures, bind the sender to its key and approve a
Follow before calling `wire.acceptFollow(verifiedFollow, postOptions)`.
The host retains follower state, handles Undo and resolves the approved
inbox. Neither signing method performs network I/O.

[Protocol tests](../tests/organization-wire.test.ts) cover the wire documents,
actor isolation, signature inputs and withdrawal behavior.
