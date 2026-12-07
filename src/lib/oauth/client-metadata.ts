import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import {
  defaultResolver,
  isBlockedAddress,
  type Resolver,
} from '../../modules/web/url-guard.js';

const MAX_BYTES = 5120;
export const isMetadataClientId = (id: string) =>
  /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(id);

/** Dependencies are replaceable for offline integration tests. */
export const metadataTransport: {
  resolve: Resolver;
  request: typeof httpsRequest;
} = {
  resolve: defaultResolver,
  request: httpsRequest,
};

function metadataUrl(id: string): URL {
  if (id.length > 512 || /[\x00-\x20\x7f\\#]/.test(id))
    throw new Error('invalid URL');
  const raw = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)(\/[^?#]*)/.exec(id);
  if (
    !raw ||
    raw[1].includes('@') ||
    raw[2].split('/').some((part) => /^(?:\.|%2e){1,2}$/i.test(part))
  )
    throw new Error('invalid URL');
  const url = new URL(id);
  const host = url.hostname;
  const labels = host.split('.');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    isIP(host.replace(/^\[|\]$/g, '')) ||
    host.length > 253 ||
    labels.length < 2 ||
    labels.some(
      (label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
    ) ||
    /^\d+$/.test(labels.at(-1)!)
  )
    throw new Error('invalid URL');
  return url;
}

export interface MetadataResponse {
  body: unknown;
  maxAge: number;
}

/** Fetch directly with hostname TLS verification and a pinned DNS result. */
export async function fetchClientMetadata(
  id: string,
): Promise<MetadataResponse> {
  const url = metadataUrl(id);
  const signal = AbortSignal.timeout(5000);
  const addresses = await Promise.race([
    metadataTransport.resolve(url.hostname),
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error('timeout')), {
        once: true,
      }),
    ),
  ]);
  if (!addresses.length || addresses.some(isBlockedAddress))
    throw new Error('blocked address');
  const address = addresses[0];
  const options: RequestOptions = {
    hostname: url.hostname,
    port: url.port || undefined,
    path: url.pathname + url.search,
    method: 'GET',
    servername: url.hostname,
    agent: false,
    signal,
    lookup: (_hostname, options, callback) => {
      const family = isIP(address);
      if (options.all) {
        (
          callback as (
            error: NodeJS.ErrnoException | null,
            addresses: Array<{ address: string; family: number }>,
          ) => void
        )(null, [{ address, family }]);
      } else callback(null, address, family);
    },
  };
  return new Promise((resolve, reject) => {
    const req = metadataTransport.request(options, (res) => {
      const length = res.headers['content-length'];
      const type = res.headers['content-type'] ?? '';
      if (
        res.statusCode !== 200 ||
        !/^(?:application\/json|[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+\+json)(?:\s*;|\s*$)/i.test(
          type,
        ) ||
        (length !== undefined &&
          (!/^\d+$/.test(length) || Number(length) > MAX_BYTES))
      ) {
        res.destroy();
        reject(new Error('invalid response'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          res.destroy();
          reject(new Error('response too large'));
        } else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('response aborted')));
      res.on('end', () => {
        try {
          const body: unknown = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(
              Buffer.concat(chunks),
            ),
          );
          if (!body || typeof body !== 'object' || Array.isArray(body))
            throw new Error('invalid document');
          const match = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i.exec(
            res.headers['cache-control'] ?? '',
          );
          const age = /^\d+$/.test(res.headers.age ?? '')
            ? Number(res.headers.age)
            : 0;
          const maxAge = match
            ? Math.min(
                86400,
                Math.max(
                  300,
                  Math.min(Number(match[1]), Number.MAX_SAFE_INTEGER) -
                    Math.min(age, Number.MAX_SAFE_INTEGER),
                ),
              )
            : 3600;
          resolve({ body, maxAge });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}
