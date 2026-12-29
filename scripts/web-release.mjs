import {createHash} from 'node:crypto';

const buildMeta=/<meta name="okta-desk-build" content="(?:__DESK_BUILD__|[a-f0-9]{64})"\/>/g;
const placeholder='<meta name="okta-desk-build" content="__DESK_BUILD__"/>';
const digest=bytes=>createHash('sha256').update(bytes).digest('base64url');
const zipDirectoryEntry=Buffer.from([0x50,0x4b,0x01,0x02]);

export function packagedAsset(bytes,filename=''){
  const contents=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
  if(/\.apk$/i.test(filename)||(contents.includes(zipDirectoryEntry)&&contents.includes('AndroidManifest.xml'))){
    throw new Error('Android installers must use the verified release handler');
  }
  return {body:contents.toString('base64'),tag:'"'+digest(contents)+'"'};
}

// Embed text only after stamping and merging the previous client. This keeps
// the release compressible without changing hashes, import offsets or binaries.
export function embeddedAssets(assets){
  return Object.fromEntries(Object.entries(assets).map(([url,asset])=>{
    if(!/\.(?:js|css|html|txt|svg|json|webmanifest)$/.test(url))return [url,asset];
    const {body,...metadata}=asset,bytes=Buffer.from(body,'base64'),text=bytes.toString('utf8');
    // Keep the original decoder for BOM-prefixed modules and non-UTF-8 data.
    if(text.startsWith('\uFEFF')||!Buffer.from(text).equals(bytes))return [url,asset];
    return [url,{...metadata,text}];
  }));
}

export function stampWebRelease(html,assets){
  if(html.match(buildMeta)?.length!==1)throw new Error('Expected one Okta-Desk build meta tag in the HTML shell.');
  const template=html.replace(buildMeta,placeholder);
  // The generated descriptor and the build field in HTML cannot participate
  // in their own hash. Every other deployed browser byte contributes via its ETag.
  const tags=new Map(Object.entries(assets).map(([url,asset])=>[url,asset.tag]));
  tags.delete('/desk-version.json');
  tags.set('/index.html','"'+digest(template)+'"');
  const manifest=[...tags.keys()].sort().map(url=>[url,tags.get(url)]);
  const build=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  return {html:template.replace(placeholder,placeholder.replace('__DESK_BUILD__',build)),descriptor:JSON.stringify({build})+'\n'};
}
