import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {beginEntry} from '../src/server/media.js';

test('draft marking stays synchronous while deferred physical cleanup joins per database and retries failure',async t=>{
 const db=database();t.after(()=>db.close());
 await db.prepare("INSERT INTO members(id,name,role,joined_at) VALUES('fixture','Fixture','barista',0)").run();
 const value=()=>({id:crypto.randomUUID(),kind:'writeoff',area:'',branch:'fixture',day:'2026-01-01',title:'synthetic',body:'',files:[]});
 const viewer={id:'fixture',active_format:'brew'};
 const old=value();await beginEntry(old,{DB:db},viewer);
 await db.prepare('UPDATE board_entries SET created_at=0 WHERE id=?').bind(old.id).run();
 await db.prepare('INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,0,?,?,1,?)').bind(crypto.randomUUID(),old.id,'old.pdf','application/pdf','synthetic-key').run();
 let release,deletes=0,fail=true;
 const env={DB:db,BUCKET:{delete:async()=>{deletes++;await new Promise(resolve=>release=resolve);if(fail)throw Error('synthetic');}}};
 const work=[],ctx={waitUntil:promise=>work.push(promise)};
 await beginEntry(value(),env,viewer,ctx);
 assert.equal(await db.prepare('SELECT status FROM board_entries WHERE id=?').bind(old.id).first('status'),'discarded');
 assert.equal(deletes,1);
 await beginEntry(value(),env,viewer,ctx);assert.equal(deletes,1);
 release();await Promise.all(work);assert(await db.prepare('SELECT 1 FROM board_entries WHERE id=?').bind(old.id).first());
 fail=false;await beginEntry(value(),env,viewer,ctx);assert.equal(deletes,2);release();await Promise.all(work);
 assert.equal(await db.prepare('SELECT 1 FROM board_entries WHERE id=?').bind(old.id).first(),null);
 // No context retains the await contract.
 const old2=value();await beginEntry(old2,{DB:db},viewer);await db.prepare('UPDATE board_entries SET created_at=0 WHERE id=?').bind(old2.id).run();
 await db.prepare('INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key) VALUES(?,?,0,?,?,1,?)').bind(crypto.randomUUID(),old2.id,'old.pdf','application/pdf','synthetic-key-2').run();
 let finished=false;const pending=beginEntry(value(),env,viewer).then(()=>finished=true);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(finished,false);release();await pending;assert.equal(finished,true);
});
