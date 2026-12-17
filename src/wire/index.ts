import { createHash } from 'node:crypto';
import { buildBrandActorUris } from '../services/BrandActorService.js';
import type { WebFingerResource } from '../services/WebFingerService.js';
import type { Accept, OrderedCollection, Organization, PublicKey } from '../types/activitystreams.js';
import {
  activity, context, html, project, requireValid,
  type DeliveryOptions, type NoticeDelivery, type ProjectionOptions, type PublishedNotice,
} from './notice.js';
import { actorKey, httpsUrl, preparePost, type PostOptions } from './sign.js';

export type { DeliveryOptions, NoticeActivity, NoticeDelivery, ProjectionOptions, PublishedNotice } from './notice.js';
export type { PostOptions } from './sign.js';

export interface OrganizationWireOptions {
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
  const parts = /^@([a-z0-9-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(handle);
  requireValid(parts && httpsUrl(origin).origin === origin && httpsUrl(siteOrigin).origin === siteOrigin);
  const [, username, domain] = parts;
  const subject = `acct:${username}@${domain}`;
  const uris = buildBrandActorUris(username, origin);
  const { actorId, publicKeyId, inbox, outbox, following, followers } = uris;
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
      if (resource !== subject && resource !== uris.webFingerResource && resource !== actorId) return null;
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
        '@context': context, id: `${actorId}/accepts/${hash}`, type: 'Accept',
        actor: actorId, to: [actor], object: { type, id, actor, object },
      };
      return preparePost(accept, publicKeyId, key, post);
    },
  };
}
