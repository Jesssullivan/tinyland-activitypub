import { createHash } from 'node:crypto';
import type { Activity, Image, Note, Tombstone } from '../types/activitystreams.js';
import { httpsUrl, instant } from './sign.js';

export const context = 'https://www.w3.org/ns/activitystreams';

interface NoticeItem {
  title: string;
  body: string;
  date: string;
  postedAt: string;
  url: string;
  photo?: { url: string; alt: string; width: number; height: number };
  event?: { start: string; end: string | null; place: string | null; calendarUrl: string };
}

type Change = { operation: 'Create' | 'Update'; item: NoticeItem } | { operation: 'Delete' };

/** Structural input from a host's due delivery transfer. No dependency on its private tables. */
export type NoticeDelivery = {
  channel: 'activitypub';
  actor: string;
  noticeId: string;
  revision: number;
  url: string;
  key: string;
} & Change;

/** Store exactly one current row per actor and notice. A tombstone has no item. */
export type PublishedNotice = {
  actorId: string;
  noticeId: string;
  revision: number;
  publishedAt: string;
  releasedAt: string;
} & Change;

export interface NoticeActivity extends Activity {
  type: 'Create' | 'Update' | 'Delete';
  actor: string;
  object: Note | Tombstone;
  published: string;
}

export interface DeliveryOptions {
  /** True for a destination that still needs its first copy of this Note. */
  firstDelivery?: boolean;
}

export interface ProjectionOptions {
  releasedAt: string | Date;
  previous?: PublishedNotice | null;
}

export function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid notice or actor');
}

function fields(row: object, allowed: string[]): void {
  requireValid(row && typeof row === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(row)) &&
    Object.keys(row).every(key => allowed.includes(key)));
}

function text(value: string): string {
  requireValid(typeof value === 'string' && value.trim().length > 0);
  return value;
}

export function html(value: string): string {
  return text(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;').replace(/\r\n?|\n/g, '<br>');
}

function publicLink(value: string, origin: string): string {
  const parsed = httpsUrl(value);
  requireValid(parsed.origin === origin && !value.includes('?'));
  return value;
}

function noticeReference(id: string): void {
  requireValid(typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id));
}

export function objectToken(actorId: string, noticeId: string): string {
  noticeReference(noticeId);
  return createHash('sha256').update(JSON.stringify(['notice/v1', actorId, noticeId])).digest('base64url');
}

export function objectId(actorId: string, noticeId: string): string {
  return `${new URL(actorId).origin}/ap/objects/${objectToken(actorId, noticeId)}`;
}

function photoType(url: string): string {
  if (/\.jpe?g$/i.test(url)) return 'image/jpeg';
  if (/\.png$/i.test(url)) return 'image/png';
  if (/\.webp$/i.test(url)) return 'image/webp';
  throw new Error('Expected a prepared public photo');
}

function itemForSite(input: NoticeItem, origin: string): NoticeItem {
  fields(input, ['title', 'body', 'date', 'postedAt', 'url', 'photo', 'event']);
  const { title, body, date, postedAt, url, photo, event } = input;
  requireValid(/^\d{4}-\d\d-\d\d$/.test(date) && new Date(date).toISOString().slice(0, 10) === date);
  const item: NoticeItem = {
    title: text(title), body: text(body), date, postedAt: instant(postedAt), url: publicLink(url, origin),
  };
  if (photo) {
    fields(photo, ['url', 'alt', 'width', 'height']);
    const { width, height } = photo;
    requireValid(Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0);
    item.photo = { url: publicLink(photo.url, origin), alt: text(photo.alt), width, height };
    photoType(item.photo.url);
  }
  if (event) {
    fields(event, ['start', 'end', 'place', 'calendarUrl']);
    item.event = {
      start: instant(event.start), end: event.end === null ? null : instant(event.end),
      place: event.place === null ? null : text(event.place),
      calendarUrl: publicLink(event.calendarUrl, origin),
    };
  }
  return item;
}

/** The host locks the previous row and commits the replacement with its outbound jobs. */
export function project(
  actorId: string, handle: string, siteOrigin: string,
  delivery: NoticeDelivery, { releasedAt, previous }: ProjectionOptions,
): PublishedNotice {
  fields(delivery, ['key', 'noticeId', 'revision', 'channel', 'url', 'actor', 'operation', 'item']);
  requireValid(delivery.channel === 'activitypub' && delivery.actor === handle &&
    typeof delivery.key === 'string' && delivery.key.length > 0);
  const { noticeId, operation, revision } = delivery;
  noticeReference(noticeId);
  requireValid(Number.isSafeInteger(revision) && revision > 0);
  const url = publicLink(delivery.url, siteOrigin);
  const at = instant(releasedAt);
  if (previous) {
    activity(actorId, siteOrigin, previous);
    requireValid(previous.actorId === actorId && previous.noticeId === noticeId &&
      previous.operation !== 'Delete' && previous.revision < revision && previous.releasedAt <= at &&
      previous.item.url === url && (operation === 'Update' || operation === 'Delete'));
  } else {
    requireValid(operation === 'Create');
  }
  const row = { actorId, noticeId, revision, publishedAt: previous?.publishedAt ?? at, releasedAt: at };
  if (operation === 'Delete') return { ...row, operation };
  const item = itemForSite(delivery.item, siteOrigin);
  requireValid(item.url === url && item.postedAt <= row.publishedAt);
  return { ...row, operation, item };
}

function image(photo: NonNullable<NoticeItem['photo']>): Image {
  return {
    type: 'Image', id: photo.url, url: photo.url, name: photo.alt,
    width: photo.width, height: photo.height, mediaType: photoType(photo.url),
  };
}

function content({ title, body, date, event, url }: NoticeItem): string {
  const info = event
    ? [event.start, event.end, event.place].filter(v => v !== null).map(html).join(' · ') +
      ` · <a href="${html(event.calendarUrl)}">Calendar</a>`
    : date;
  return `<p><a href="${html(url)}">${html(title)}</a></p><p>${html(body)}</p><p>${info}</p>`;
}

export function activity(
  actorId: string, siteOrigin: string, current: PublishedNotice, { firstDelivery = false }: DeliveryOptions = {},
): NoticeActivity {
  fields(current, ['actorId', 'noticeId', 'revision', 'operation', 'publishedAt', 'releasedAt', 'item']);
  const { noticeId, revision, operation, publishedAt, releasedAt } = current;
  requireValid(Number.isSafeInteger(revision) && revision > 0);
  requireValid(current.actorId === actorId && instant(publishedAt) === publishedAt &&
    instant(releasedAt) === releasedAt && releasedAt >= publishedAt);
  const id = objectId(actorId, noticeId);
  // A delayed first copy and a correction carry the same current Note.
  // Their activity IDs must differ for remote deduplication.
  requireValid(typeof firstDelivery === 'boolean');
  const type = operation === 'Update' && firstDelivery ? 'Create' : operation;
  const change = createHash('sha256').update(JSON.stringify([id, revision, type])).digest('hex');
  const audience = { to: [`${context}#Public`], cc: [`${actorId}/followers`] };
  let object: Note | Tombstone;
  if (operation === 'Delete') {
    object = { id, type: 'Tombstone', formerType: 'Note', deleted: releasedAt };
  } else {
    requireValid(operation === 'Create' || operation === 'Update');
    const item = itemForSite(current.item, siteOrigin);
    object = {
      id, type: 'Note', attributedTo: actorId, ...audience, published: publishedAt,
      ...(operation === 'Update' ? { updated: releasedAt } : {}),
      url: item.url, mediaType: 'text/html', content: content(item),
      attachment: item.photo ? [image(item.photo)] : [],
    };
  }
  return {
    '@context': context, id: `${id}#activity-${change}`, type, actor: actorId,
    ...audience, published: releasedAt, object,
  };
}
