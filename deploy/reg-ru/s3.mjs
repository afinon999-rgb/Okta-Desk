import {randomUUID} from 'node:crypto';
import {AwsClient} from 'aws4fetch';
import {trainingVideoLimit} from '../../src/collections.js';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const objectKey = new RegExp('^(?:files/' + uuid + '/' + uuid + '|chat/' + uuid + ')$');

function metadata(headers) {
  const etag = headers.get('etag');
  const range = headers.get('content-range');
  const length = range ? /^bytes \d+-\d+\/(\d+)$/.exec(range)?.[1] : headers.get('content-length');
  const size = Number(length);
  if (!etag || !length || !Number.isSafeInteger(size) || size < 0) throw Error('Incomplete S3 object metadata');
  const version = headers.get('x-amz-meta-okta-revision') || headers.get('x-amz-version-id') || etag;
  return {etag, version, size};
}

// Wrap only the server's storage credentials. Staff requests still go through the application's ACLs.
export function s3Bucket(env, send = fetch) {
  const url = new URL(env.OKTA_S3_ENDPOINT);
  const bucket = env.OKTA_S3_BUCKET;
  if (url.protocol !== 'https:' || url.origin !== env.OKTA_S3_ENDPOINT || /[@?#]/.test(env.OKTA_S3_ENDPOINT)) {
    throw Error('OKTA_S3_ENDPOINT must be an HTTPS origin');
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '') || bucket.includes('..')) throw Error('Invalid S3 bucket name');
  if (!env.OKTA_S3_ACCESS_KEY_ID || !env.OKTA_S3_SECRET_ACCESS_KEY || !env.OKTA_S3_REGION) throw Error('Incomplete S3 credentials or region');
  const client = new AwsClient({service:'s3', region:env.OKTA_S3_REGION, accessKeyId:env.OKTA_S3_ACCESS_KEY_ID, secretAccessKey:env.OKTA_S3_SECRET_ACCESS_KEY});
  const base = url.origin + '/' + bucket;
  const objectUrl = key => {
    if (!objectKey.test(key)) throw Error('Invalid S3 object key');
    return base + '/' + key;
  };
  async function request(method, target, {headers, body} = {}) {
    const signed = await client.sign(target, {method, headers, body, redirect:'error', signal:AbortSignal.timeout(300000)});
    return send(signed);
  }
  async function discard(response, allowed) {
    await response.body?.cancel();
    if (!allowed.includes(response.status)) throw Error('S3 returned HTTP ' + response.status);
  }
  return {
    async head(key) {
      const response = await request('HEAD', objectUrl(key));
      if (response.status === 404) return null;
      await discard(response, [200]);
      return metadata(response.headers);
    },
    async put(key, value, {httpMetadata, declaredSize} = {}) {
      const stream = value instanceof ReadableStream;
      const size = stream ? declaredSize : value.byteLength;
      if (!Number.isSafeInteger(size) || size <= 0 || size > trainingVideoLimit) throw Error('Invalid S3 upload size');
      const version = randomUUID();
      const headers = {'content-type':httpMetadata?.contentType || 'application/octet-stream', 'content-length':String(size), 'x-amz-meta-okta-revision':version};
      const response = await request('PUT', objectUrl(key), {headers, body:value});
      await discard(response, [200]);
      const etag = response.headers.get('etag');
      if (!etag) throw Error('S3 omitted the uploaded object ETag');
      return {version, size, etag};
    },
    async get(key, {range, onlyIf} = {}) {
      const headers = {};
      if (range) {
        if (!Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.length) || range.offset < 0 || range.length < 1) throw Error('Invalid S3 range');
        headers.range = 'bytes=' + range.offset + '-' + (range.offset + range.length - 1);
      }
      if (onlyIf?.etagMatches) headers['if-match'] = onlyIf.etagMatches;
      const response = await request('GET', objectUrl(key), {headers});
      if (response.status === 404 || response.status === 412) {
        await response.body?.cancel();
        return null;
      }
      if (response.status !== (range ? 206 : 200)) await discard(response, []);
      try {
        const meta = metadata(response.headers);
        if (range && response.headers.get('content-range') !== 'bytes ' + range.offset + '-' + (range.offset + range.length - 1) + '/' + meta.size) {
          throw Error('S3 returned a different byte range');
        }
        return {...meta, body:response.body, arrayBuffer:() => response.arrayBuffer()};
      } catch (error) {
        await response.body?.cancel();
        throw error;
      }
    },
    async delete(keys) {
      // Equality and the application-owned UUID namespace are checked for every object.
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        await discard(await request('DELETE', objectUrl(key)), [200, 204, 404]);
      }
    },
    async verify() {
      // A versioned bucket would retain earlier copies of expired invoices. A general expiry could erase training.
      const versioning = await request('GET', base + '?versioning');
      if (!versioning.ok) await discard(versioning, []);
      const versions = await versioning.text();
      if (!versions.includes('VersioningConfiguration') || /<(?:\w+:)?Status\b/.test(versions)) throw Error('Okta-Desk needs a dedicated unversioned bucket');
      const lifecycle = await request('GET', base + '?lifecycle');
      const policy = await lifecycle.text();
      if (!(lifecycle.status === 404 && policy.includes('NoSuchLifecycleConfiguration')) &&
          !(lifecycle.ok && policy.includes('LifecycleConfiguration') && !/<(?:\w+:)?(?:Expiration|NoncurrentVersionExpiration)\b/.test(policy))) {
        throw Error('Verify S3 lifecycle. Object expiry is managed by Okta-Desk');
      }
      const key = 'chat/' + randomUUID();
      const probe = Uint8Array.of(79, 68);
      try {
        const uploaded = await this.put(key, probe);
        const head = await this.head(key);
        if (head?.version !== uploaded.version || head.etag !== uploaded.etag || head.size !== probe.length) throw Error('S3 metadata check failed');
        const part = await this.get(key, {onlyIf:{etagMatches:head.etag}, range:{offset:1,length:1}});
        if (!part || new Uint8Array(await part.arrayBuffer())[0] !== probe[1]) throw Error('S3 range check failed');
        const anonymous = await send(new Request(objectUrl(key), {redirect:'error', signal:AbortSignal.timeout(10000)}));
        await discard(anonymous, [401,403,404]);
        const listing = await send(new Request(base + '?list-type=2&max-keys=0', {redirect:'error', signal:AbortSignal.timeout(10000)}));
        await discard(listing,[401,403,404]);
      } finally {
        await this.delete(key);
      }
      if (await this.head(key)) throw Error('S3 deletion check failed');
    }
  };
}
