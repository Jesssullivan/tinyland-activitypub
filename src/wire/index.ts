import { createHash } from 'node:crypto';
import { AP_ID_PATTERN } from '../public-path.js';
import type { WebFingerResource } from '../services/WebFingerService.js';
import type { Accept, OrderedCollection, Organization, PublicKey } from '../types/activitystreams.js';
import {
  activity, context, html, objectId, objectToken, project, requireValid,
  type DeliveryOptions, type NoticeDelivery, type ProjectionOptions, type PublishedNotice,
} from './notice.js';
import { actorKey, httpsUrl, preparePost, type PostOptions } from './sign.js';

export { AP_ID_PATTERN, PUBLIC_PATH, isInboxContentType } from '../public-path.js';
export type { DeliveryOptions, NoticeActivity, NoticeDelivery, ProjectionOptions, PublishedNotice } from './notice.js';
export type { PostOptions } from './sign.js';

export type OrganizationWireOptions = {
  /** Public @name@domain, which may use a different domain from the actor. */
  handle: string;
  /** Origin serving the actor, its inbox, outbox and objects. */
  origin: string;
  /** Origin serving canonical pages and prepared public media. */
  siteOrigin: string;
  profile: string;
  name: string;
  summary?: string;
  publicKeyPem: string;
} & (
  /** A durable installation identity unique to this actor. */
  | { installationId: string; actorToken?: never }
  /** A previously allocated opaque actor token. */
  | { actorToken: string; installationId?: never }
);

/** Keep this namespace stable. Handles, profile fields and signing keys can change. */
export function deriveActorToken(installationId: string): string {
  requireValid(typeof installationId === 'string' && installationId.length > 0 &&
    installationId.trim() === installationId);
  return createHash('sha256').update(JSON.stringify(['organization/v1', installationId])).digest('base64url');
}

export interface VerifiedFollow {
  type: 'Follow';
  id: string;
  actor: string;
  object: string;
}

/** Independent, stateless wire format for an explicitly public organization. */
export function createOrganizationWire(options: OrganizationWireOptions) {
  const { handle, origin, siteOrigin, profile, name, summary } = options;
  const parts = /^@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(handle);
  requireValid(parts && httpsUrl(origin).origin === origin && httpsUrl(siteOrigin).origin === siteOrigin);
  const [, username, domain] = parts;
  const subject = `acct:${username}@${domain}`;
  requireValid((options.actorToken === undefined) !== (options.installationId === undefined));
  const token = options.actorToken === undefined ? deriveActorToken(options.installationId) : options.actorToken;
  requireValid(typeof token === 'string' && AP_ID_PATTERN.test(token));
  const actorId = `${origin}/ap/actors/${token}`;
  const publicKeyId = `${actorId}#main-key`;
  const inbox = `${actorId}/inbox`;
  const outbox = `${actorId}/outbox`;
  const followers = `${actorId}/followers`;
  const following = `${actorId}/following`;
  const actorResource = `acct:${username}@${new URL(origin).hostname}`;
  const key = actorKey(options.publicKeyPem);
  const publicKeyPem = key.export({ type: 'spki', format: 'pem' }).toString();
  requireValid(typeof name === 'string' && name.trim() && !httpsUrl(profile).search);
  const description = summary ? html(summary) : '';
  const asActivity = (row: PublishedNotice, delivery?: DeliveryOptions) =>
    activity(actorId, siteOrigin, row, delivery);

  return {
    actor(): Organization & { preferredUsername: string; publicKey: PublicKey } {
      return {
        '@context': [context, 'https://w3id.org/security/v1'],
        type: 'Organization', id: actorId, preferredUsername: username, name, summary: description,
        url: profile, inbox, outbox, followers, following,
        publicKey: { id: publicKeyId, owner: actorId, publicKeyPem },
      };
    },

    webfinger(resource: string): WebFingerResource | null {
      if (resource !== subject && resource !== actorResource && resource !== actorId) return null;
      return {
        subject, aliases: [actorId, profile],
        links: [
          { rel: 'self', type: 'application/activity+json', href: actorId },
          { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: profile },
        ],
      };
    },

    project(delivery: NoticeDelivery, release: ProjectionOptions): PublishedNotice {
      return project(actorId, handle, siteOrigin, delivery, release);
    },

    activity: asActivity,
    objectToken: (noticeId: string) => objectToken(actorId, noticeId),
    objectId: (noticeId: string) => objectId(actorId, noticeId),

    object(current: PublishedNotice | null): Response {
      const headers = { 'cache-control': 'no-store', 'content-type': 'application/activity+json' };
      if (!current) return new Response(null, { status: 404, headers });
      const { object } = asActivity(current);
      return Response.json({ '@context': context, ...object }, {
        status: object.type === 'Tombstone' ? 410 : 200, headers,
      });
    },

    /** Accept current rows only. A history containing an older copy is unsafe to serve. */
    outbox(current: readonly PublishedNotice[]): OrderedCollection {
      const ids = new Set<string>();
      const orderedItems = current.map(row => {
        requireValid(!ids.has(row.noticeId));
        ids.add(row.noticeId);
        return asActivity(row);
      }).filter(entry => entry.type !== 'Delete').sort((a, b) =>
        b.published.localeCompare(a.published) || a.id.localeCompare(b.id));
      return {
        '@context': context, id: outbox, type: 'OrderedCollection',
        totalItems: orderedItems.length, orderedItems,
      };
    },

    signedPost(current: PublishedNotice, post: PostOptions & DeliveryOptions): Promise<Request> {
      return preparePost(asActivity(current, post), publicKeyId, key, post);
    },

    /** The host authenticates and approves the Follow and resolves the follower's inbox. */
    acceptFollow(follow: VerifiedFollow, post: PostOptions): Promise<Request> {
      const { type, actor, object, id } = follow;
      requireValid(type === 'Follow' && object === actorId && actor !== actorId);
      httpsUrl(actor);
      httpsUrl(id);
      const hash = createHash('sha256').update(JSON.stringify([actor, id])).digest('hex');
      const accept: Accept = {
        '@context': context, id: `${actorId}#accept-${hash}`, type: 'Accept',
        actor: actorId, to: [actor], object: { type, id, actor, object },
      };
      return preparePost(accept, publicKeyId, key, post);
    },
  };
}
