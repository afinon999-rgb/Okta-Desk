// Temporary diagnostic: read simulator process labels, never launch/change apps.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);
export function parseNativeHosts(text){
  const found=[];
  for(const match of text.matchAll(/UIKitApplication:([A-Za-z0-9._-]+)(?:\[|\s|$)/gm))found.push(match[1]);
  for(const match of text.matchAll(/^\s*"?([A-Za-z0-9._-]*webapp[A-Za-z0-9._-]*)"?\s*=\s*\{/gmi))found.push(match[1]);
  return [...new Set(found)].slice(0,20);
}
export async function nativeHosts(udid){
  if(!/^[a-f0-9-]{36}$/i.test(udid||''))return [];
  const result=await Promise.allSettled([
    execute('xcrun',['simctl','spawn',udid,'launchctl','list'],{timeout:5000,maxBuffer:512000}),
    execute('xcrun',['simctl','listapps',udid],{timeout:5000,maxBuffer:2000000})
  ]);
  return parseNativeHosts(result.filter(row=>row.status==='fulfilled').map(row=>row.value.stdout).join('\n'));
}
