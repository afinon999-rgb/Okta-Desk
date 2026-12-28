// Run as the service user, with the unit's own EnvironmentFile. Never start a second worker.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {statfs} from 'node:fs/promises';
import {bridge} from './bridge.mjs';

if(process.geteuid()===0)throw Error('Use the service account');
const state=process.env.OKTA_DATA_DIR;
const db=new DatabaseSync(join(state,'desk.sqlite'),{readOnly:true});
try {
  const disk=await statfs(state);
  if(disk.bsize*disk.bavail<9*1024**3)throw Error('Insufficient spare space');
  const reader={prepare(query){
    const statement=db.prepare(query);
    return {bind(...args){return {first:()=>statement.get(...args)};}};
  }};
  await bridge(process.env,reader);
  console.log('STORAGE_PREFLIGHT_OK');
} finally {db.close();}
