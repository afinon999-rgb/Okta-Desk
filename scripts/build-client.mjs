import {retryModule} from '../src/module-retry.js';
import {privacyDocument} from '../src/privacy.js';
import * as esbuild from 'esbuild';
import {cp,mkdir,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {packagedAsset,stampWebRelease} from './web-release.mjs';

// esbuild splits shared modules by the set of pages importing them. Give
// lazy pages the same static shell dependencies to avoid dozens of small
// requests before the first state check. Never add a page to the shell.
async function shareShellImports(root,app){
  const {metafile:{inputs}}=await esbuild.build({absWorkingDir:root,entryPoints:[app],
    bundle:true,packages:'external',loader:{'.css':'empty'},write:false,metafile:true});
  const staticImports=file=>inputs[file].imports.filter(item=>!item.external&&item.kind==='import-statement').map(item=>item.path);
  const shell=new Set([app]);
  for(const file of shell)for(const child of staticImports(file))shell.add(child);
  // A page may also be statically imported (e.g. owner-profile). Injecting
  // dependencies there could create a cycle or change the CSS cascade.
  const pages=new Set();
  for(const {imports} of Object.values(inputs))for(const item of imports){
    if(item.kind==='dynamic-import'&&!item.external&&!shell.has(item.path))pages.add(path.resolve(root,item.path));
  }
  const shared=staticImports(app).filter(file=>!file.endsWith('?stylesheet'));
  return {name:'shared-shell',setup(build){
    build.onLoad({filter:/\.jsx$/},async ({path:file})=>{
      if(!pages.has(file))return;
      const imports=shared.map(child=>{
        const local=path.relative(path.dirname(file),path.resolve(root,child)).split(path.sep).join('/');
        return 'import '+JSON.stringify('./'+local)+';';
      });
      return {contents:await readFile(file,'utf8')+'\n'+imports.join('\n'),loader:'jsx'};
    });
  }};
}

// Both the VPS worker and the iOS simulator exercise these same browser assets.
export async function buildClient(root, directory) {
  await mkdir(directory,{recursive:true});
  const routeStyles={
    name:'route-styles',
    setup(build){
      // An absolute path in esbuild's custom namespace changes the app's version between build machines.
      build.onResolve({filter:/\.css\?stylesheet$/},args=>({
        path:path.relative(root,path.resolve(args.resolveDir,args.path.split('?')[0])).split(path.sep).join('/'),namespace:'route-style'
      }));
      build.onLoad({filter:/.*/,namespace:'route-style'},async args=>{
        const css=await esbuild.transform(await readFile(path.resolve(root,args.path),'utf8'),{loader:'css',minify:true});
        return {contents:css.code,loader:'file'};
      });
    }
  };
  const app='src/client/app.jsx';
  const sharedShell=await shareShellImports(root,app);
  const js=await esbuild.build({absWorkingDir:root,entryPoints:[app],outdir:path.join(directory,'assets'),entryNames:'okta-desk-[hash]',
    publicPath:'/assets',chunkNames:'[name]-[hash]',assetNames:'[name]-[hash]',splitting:true,format:'esm',minify:true,bundle:true,
    target:['safari16','chrome104'],charset:'utf8',metafile:true,legalComments:'none',plugins:[routeStyles,sharedShell],
    external:['/fonts/*'],define:{'process.env.NODE_ENV':'"production"'}});
  const early=await esbuild.build({absWorkingDir:root,entryPoints:['src/client/launch-entry.js'],outdir:path.join(directory,'assets'),entryNames:'okta-launch-[hash]',
    bundle:true,format:'iife',minify:true,target:['safari16','chrome104'],metafile:true,legalComments:'none'});
  const [launch]=Object.keys(early.metafile.outputs);
  const outputs=js.metafile.outputs;
  const [entry,main]=Object.entries(outputs).find(([,metadata])=>metadata.entryPoint===app);
  // esbuild emits CSS companions for lazy JS even when the shell already includes
  // every input. Keep independent stylesheet assets and the shell's CSS untouched.
  const removedStyles=new Set();
  const mainStyleInputs=new Set(Object.keys(outputs[main.cssBundle]?.inputs||{}));
  for(const metadata of Object.values(outputs)){
    const css=metadata.cssBundle;
    if(!css||css===main.cssBundle)continue;
    const inputs=Object.keys(outputs[css]?.inputs||{});
    if(inputs.length&&inputs.every(input=>mainStyleInputs.has(input))){
      await rm(path.resolve(root,css),{force:true});removedStyles.add(css);
    }
  }
  const url=file=>'/'+path.relative(directory,path.resolve(root,file)).split(path.sep).join('/');
  const imports=file=>outputs[file].imports.filter(item=>item.kind==='import-statement'&&!item.external).map(item=>item.path);
  function closure(entry){
    const files=new Set([entry]);
    for(const file of files)for(const child of imports(file))files.add(child);
    return files;
  }
  const shell=closure(entry);
  // Do not put modulepreload in HTML. A failed preload may survive
  // a manual reload in WebKit. Only Chromium can opt in via the helper.
  // Warming starts only when a page opens. Never load other dynamic imports,
  // or give shell singletons (including React) alternate module identities.
  const graph={},retryImports={};
  for(const [file,out] of Object.entries(outputs)){
    if(!file.endsWith('.js')||shell.has(file))continue;
    const children=imports(file).filter(child=>!shell.has(child)).map(url);
    if(!children.length)continue;
    retryImports[url(file)]=children;
    if(out.entryPoint)graph[url(file)]=[...closure(file)].filter(child=>child!==file&&!shell.has(child)).map(url);
  }
  const modules=Object.keys(outputs).filter(file=>file.endsWith('.js')).map(url).sort();
  const lengths=Object.fromEntries(Object.entries(outputs).filter(([file])=>file.endsWith('.js')||file.endsWith('.css')&&!removedStyles.has(file)).map(([file,out])=>[url(file),out.bytes]));
  const styles=Object.keys(lengths).filter(path=>path.endsWith('.css')&&!path.startsWith('/assets/okta-')).sort();
  const manifest=(id,value)=>'<script type="application/json" id="'+id+'">'+JSON.stringify(value)+'</script>';
  // Share the approved master across the static cover, iOS gate and React
  // screens. The first paint must not wait on a separate icon request.
  const launchIcon=await readFile(path.join(root,'design/octopus-a-white/A-Ribbon/Icon.svg'));
  const html=(await readFile(path.join(root,'src/index.html'),'utf8'))
    .replace('__LAUNCH_ICON__',launchIcon.toString('base64'))
    .replace('__LAUNCH_JS__',url(launch)).replace('__STYLESHEET__',url(main.cssBundle)).replace('__CLIENT_JS__',url(entry))
    .replace('__PRELOADS__','<link rel="preload" as="script" href="'+url(launch)+'"/>'+
      manifest('desk-shell-bytes',Object.fromEntries([...shell].map(file=>[url(file),outputs[file].bytes])))+
      manifest('desk-shell-imports',[...shell].filter(file=>file!==entry).map(url))+
      manifest('desk-lazy-modules',modules)+
      manifest('desk-lazy-bytes',{styles,sizes:[...modules,...styles].map(path=>lengths[path])})+
      manifest('desk-lazy-imports',graph));
  await cp(path.join(root,'public'),directory,{recursive:true});
  await writeFile(path.join(directory,'privacy.html'),privacyDocument());
  const heif=path.join(root,'node_modules/libheif-js');
  const heifAssets=path.join(directory,'photo-decoder');
  const {version}=JSON.parse(await readFile(path.join(heif,'package.json'),'utf8'));
  await mkdir(heifAssets,{recursive:true});
  await Promise.all([
    cp(path.join(heif,'libheif-wasm/libheif-bundle.mjs'),path.join(heifAssets,'libheif-worker-library.js')),
    cp(path.join(heif,'libheif-wasm/LICENSE'),path.join(heifAssets,'LICENSE.txt')),
    writeFile(path.join(heifAssets,'SOURCE.txt'),
      `libheif-js ${version} (LGPL-3.0)\nhttps://www.npmjs.com/package/libheif-js/v/${version}\nhttps://github.com/catdad-experiments/libheif-js/tree/58e826020e6d52021d9351427a4c037cbc554212\nhttps://github.com/strukturag/libheif\n`),
    cp(path.join(root,'src/client/heic-worker.js'),path.join(heifAssets,'heic-worker.js'))
  ]);
  const assets={};
  async function load(dir){
   for(const item of await readdir(dir,{withFileTypes:true})){
    const f=path.join(dir,item.name);if(item.isDirectory())await load(f);else {
      assets[url(f)]=packagedAsset(await readFile(f),f);
    }
   }
  }
  await load(directory);
  // Keep one copy of each file. Validate the minifier's static JS specifiers
  // against the metafile at build time and precompute the three response tags.
  for(const [file,children] of Object.entries(retryImports)){
    const asset=assets[file],source=Buffer.from(asset.body,'base64').toString('utf8');
    const positions=[];
    for(const match of source.matchAll(/(?:from|import)\s*["'](\/assets\/[\w-]+\.js)["']/g)){
      if(children.includes(match[1]))positions.push(match.index+match[0].length-1);
    }
    if(positions.length!==children.length)throw Error('Missing static imports in '+file);
    asset.retry={positions,tags:[1,2,3].map(attempt=>packagedAsset(retryModule(source,positions,attempt)).tag)};
  }
  const stamped=stampWebRelease(html,assets);
  for(const [name,contents] of [['index.html',stamped.html],['desk-version.json',stamped.descriptor]]){
    assets['/'+name]=packagedAsset(contents);
    await writeFile(path.join(directory,name),contents);
  }
  return assets;
}
