/** The hub's raw public paths. Exclude the query before testing. Never normalize or decode the path. */
export const PUBLIC_PATH =
  /^(?:\/projection\/v[23]\/(?:[a-z0-9-]+\/(?:head\.json|manifests\/[0-9a-f]{64}\.(?:json|sig))|blobs\/sha256\/[0-9a-f]{64})|\/\.well-known\/(?:webfinger|host-meta|nodeinfo)|\/nodeinfo\/2\.1|\/inbox|\/media\/[0-9a-f]{64}|\/ap\/(?:actors\/[A-Za-z0-9_-]{16,64}(?:\/(?:inbox|outbox|followers|following))?|objects\/[A-Za-z0-9_-]{16,64}))$/;

export const AP_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Content type check for the shared or actor inbox, before reading the body. */
export function isInboxContentType(contentType: string | null | undefined): boolean {
  const value = (contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  return value === 'application/activity+json' || value === 'application/ld+json';
}
