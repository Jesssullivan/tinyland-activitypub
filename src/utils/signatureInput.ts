import crypto from 'node:crypto';

export function generateDigest(body: string): string {
  const hash = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
  return `SHA-256=${hash}`;
}

export function buildSignatureStringForSigning(
  method: string,
  url: URL,
  headers: string[],
  headerValues: Record<string, string> = {}
): string {
  const lines: string[] = [];

  for (const header of headers) {
    if (header === '(request-target)') {
      const path = url.pathname + url.search;
      lines.push(`(request-target): ${method.toLowerCase()} ${path}`);
    } else if (header === 'host') {
      lines.push(`host: ${url.host}`);
    } else if (header === 'date') {
      const dateValue = headerValues['date'] || new Date().toUTCString();
      lines.push(`date: ${dateValue}`);
    } else if (header === 'digest') {
      const digestValue = headerValues['digest'];
      if (digestValue) {
        lines.push(`digest: ${digestValue}`);
      } else {
        console.warn('[HttpSignatureService] Digest header requested but no value provided');
      }
    } else if (header === 'content-type') {
      const contentTypeValue = headerValues['content-type'] || 'application/activity+json';
      lines.push(`content-type: ${contentTypeValue}`);
    } else {
      const value = headerValues[header.toLowerCase()];
      if (value) {
        lines.push(`${header.toLowerCase()}: ${value}`);
      }
    }
  }

  return lines.join('\n');
}
