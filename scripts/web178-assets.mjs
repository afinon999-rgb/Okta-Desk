import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {brotliDecompressSync} from 'node:zlib';
import {packagedAsset} from './web-release.mjs';
import {retryModule} from '../src/module-retry.js';

// A tab holding an unsaved draft defers the update. Keep one previous
// release's lazy graph in the Worker only, after stamping the new client.
// Replace or remove this snapshot as a unit. Never chain old releases.
export async function withWeb178Assets(current){
  const packed=await readFile(new URL('./web178-assets.json.br',import.meta.url));
  const snapshot=brotliDecompressSync(packed,{maxOutputLength:6*1024*1024});
  if(createHash('sha256').update(snapshot).digest('hex')!=='f6aa2af9bf98b439f3fd3bbdf3d2f3b354c81f6104f28fc1831cf91be563fc6b'){
    throw Error('Invalid web-v178 asset snapshot');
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
