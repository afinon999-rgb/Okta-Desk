import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {brotliDecompressSync} from 'node:zlib';
import {packagedAsset} from './web-release.mjs';
import {retryModule} from '../src/module-retry.js';

// A tab holding an unsaved draft defers the update. Keep one previous
// release's lazy graph in the Worker only, after stamping the new client.
// Replace or remove this snapshot as a unit. Never chain old releases.
export async function withWeb174Assets(current){
  const packed=await readFile(new URL('./web174-assets.json.br',import.meta.url));
  const snapshot=brotliDecompressSync(packed,{maxOutputLength:6*1024*1024});
  if(createHash('sha256').update(snapshot).digest('hex')!=='bfbf86d357fa6782a1c3a7ce15ef75139cc9636e888d091f79b21b245539a9fc'){
    throw Error('Invalid web-v174 asset snapshot');
  }
  const combined={...current};
  for(const [url,{source,positions}] of Object.entries(JSON.parse(snapshot))){
    if(!/^\/assets\/(?!okta-)[\w-]+-[A-Z0-9]{8}\.(?:js|css)$/.test(url))throw Error('Unexpected legacy path '+url);
    const asset=packagedAsset(source,url);
    if(positions)asset.retry={positions,tags:[1,2,3].map(n=>packagedAsset(retryModule(source,positions,n)).tag)};
    if(Object.hasOwn(current,url)){
      if(!isDeepStrictEqual(asset,current[url]))throw Error('Immutable asset collision '+url);
    }else combined[url]=asset;
  }
  return combined;
}
