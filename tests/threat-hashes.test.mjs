import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {matchesThreatHash,THREAT_INDEX_REVISION} from '../src/server/threat-hashes.js';

test('whole-file lookup honors exact digests, byte lengths, wildcard entries and attestation revision',()=>{
  const sample=Buffer.from('synthetic benign attachment');
  const digest=createHash('sha256').update(sample).digest('hex');
  const changed=createHash('sha256').update(Buffer.concat([sample,Buffer.of(0)])).digest('hex');
  assert(matchesThreatHash(digest,sample.length,{[digest]:sample.length}));
  assert(!matchesThreatHash(changed,sample.length,{[digest]:sample.length}));
  assert(!matchesThreatHash(digest,sample.length+1,{[digest]:sample.length}));
  assert(matchesThreatHash(digest.toUpperCase(),sample.length,{[digest]:-1}));
  assert(matchesThreatHash(digest,sample.length,{[digest]:[1,sample.length]}));
  assert(!matchesThreatHash('__proto__',0));
  assert(!matchesThreatHash(digest,sample.length));
  assert.match(THREAT_INDEX_REVISION,/^clamav-sha256-\d+-\d+-[a-f0-9]{20}$/);
});
