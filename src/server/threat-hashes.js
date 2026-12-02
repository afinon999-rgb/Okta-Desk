import index from './threat-data/whole-file-sha256.json' with {type:'json'};

export const THREAT_INDEX_REVISION=index.revision;

// Call only with the digest computed from the received bytes. A miss means that
// these particular whole-file signatures did not match.
export function matchesThreatHash(sha256Hex,byteLength,hashes=index.hashes){
  if(typeof sha256Hex!=='string'||!Number.isSafeInteger(byteLength)||byteLength<0)return false;
  const digest=sha256Hex.toLowerCase();
  if(!Object.hasOwn(hashes,digest))return false;
  const applicable=hashes[digest];
  return applicable===-1||applicable===byteLength||Array.isArray(applicable)&&applicable.includes(byteLength);
}
