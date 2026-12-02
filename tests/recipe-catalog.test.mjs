import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {retireLocalRecipes} from '../src/server/retire-recipes.js';
import {sha256} from '../src/server/common.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

function fixture(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@test.invalid'};t.after(()=>DB.close());
  async function request(id,path,body,extra={}){
    const headers=new Headers(extra);
    if(id){headers.set('oai-authenticated-user-id',id);headers.set('oai-authenticated-user-email',id+'@test.invalid');}
    if(body)headers.set('Content-Type','application/json');
    return handleApi(new Request('https://board.test/api/'+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined}),env);
  }
  async function ok(...args){
    const response=await request(...args);assert.equal(response.status,200,await response.clone().text());return response.json();
  }
  async function register(id,format='brew'){
    await ok(id,'format/choose',{...registrationDetails(id+'@test.invalid',format),format,role:'barista'});
    await approveFixture(DB,id);
  }
  return {DB,ok,request,register};
}

test('old recipe routes reveal no names or documents in either region, archive, search, or editing',async t=>{
  const {DB,request,ok,register}=fixture(t);
  await register('owner');await register('staff');await register('fest','fest');
  const empty={total:0,matches:[]};
  for (const zone of ['kmv','moscow']) {
    const path='recipes?zone='+zone;
    assert.equal((await request(null,path)).status,401);
    assert.equal((await request('fest',path)).status,403);
    for(const suffix of ['','&archive=1']){
      const response=await request('staff',path+suffix);assert.equal(response.status,200);
      assert.match(response.headers.get('Cache-Control'),/no-store/);
      assert.deepEqual(await response.json(),{cards:[],hasArchive:false});
    }
    assert.equal((await request('staff',path+'&id=retired-test')).status,404);
    assert.deepEqual(await ok('staff','recipes?search=test&area=bar'),{regions:{kmv:empty,moscow:empty}});
    assert.equal((await request('owner','recipes/edit',{id:'retired-test',zone,version:0,title:'Test'})).status,404);
  }
  await DB.prepare("UPDATE staff_registration SET approval_status='declined' WHERE member_id='staff'").run();
  assert.equal((await request('staff','recipes?zone=kmv')).status,403);
});

test('retirement deletes uploaded cards, edits and attachments and preserves linked tasks, messages and unrelated documents',async t=>{
  const {DB,ok,request,register}=fixture(t);
  await register('owner');await register('staff');
  const {viewer}=await ok('owner','state');
  const doc=crypto.randomUUID(),recipe=crypto.randomUUID(),task=crypto.randomUUID(),message=crypto.randomUUID();
  await ok('owner','material',{id:doc,area:'bar',kind:'guide',title:'Тестовая инструкция',steps:'Проверить'});
  await DB.prepare("INSERT INTO materials(id,title,area,kind,summary,ingredients,steps,yield_text,version,sample,file_name,file_type,updated_at) VALUES(?,'Test','bar','recipe','','','','',1,0,'test.pdf','application/pdf',1)").bind(recipe).run();
  await DB.prepare('INSERT INTO files(material_id,contents) VALUES(?,?)').bind(recipe,new Uint8Array([1,2,3])).run();
  await DB.prepare("INSERT INTO recipe_edits(id,region,title,blocks,version,updated_at,editor) VALUES('retired-test','kmv','Test','[]',1,1,?)").bind(viewer.id).run();
  await DB.prepare("INSERT INTO tasks(id,title,details,area,audience,start_date,time,repeat_mode,updated_at,version,sample,material_id) VALUES(?,'Task','','all','everyone','2026-12-01','08:00','once',1,1,0,?)").bind(task,recipe).run();
  await DB.prepare("INSERT INTO messages(topic_id,author,body,created_at,token,material_id) VALUES('bar',?,'Message',1,?,?)").bind(viewer.id,message,recipe).run();
  const selection=JSON.stringify([{source:'catalog',id:'retired-test'},{source:'team',id:recipe},{source:'team',id:doc}]);
  await DB.prepare("INSERT INTO home_material_selections(workspace,selection,version) VALUES('brew',?,2)").bind(selection).run();
  await Promise.all([retireLocalRecipes(DB),retireLocalRecipes(DB)]);
  await retireLocalRecipes({...DB});
  for (const q of ["SELECT COUNT(*) n FROM materials WHERE kind='recipe'",'SELECT COUNT(*) n FROM files','SELECT COUNT(*) n FROM recipe_edits']) {
    assert.equal(await DB.prepare(q).first('n'),0);
  }
  for(const [table,column,id] of [['tasks','id',task],['messages','token',message]]) {
    assert.deepEqual({...await DB.prepare('SELECT material_id FROM '+table+' WHERE '+column+'=?').bind(id).first()},{material_id:null});
  }
  assert.equal((await ok('staff','material?id='+doc)).kind,'guide');
  for(const path of ['material?id=','file?id=','material-preview?id=','document-page?source=material&id=']){
    assert.equal((await request('owner',path+recipe)).status,404);
  }
  const row=await DB.prepare("SELECT selection,version FROM home_material_selections WHERE workspace='brew'").first();
  assert.deepEqual(JSON.parse(row.selection),[null,null,{source:'team',id:doc}]);assert.equal(row.version,3);
  assert.deepEqual((await DB.prepare('PRAGMA foreign_key_check').all()).results,[]);
});

test('an interrupted retirement leaves no partial deletion and retries successfully',async t=>{
  const db=database();t.after(()=>db.close());
  await db.prepare("INSERT INTO materials(id,title,kind,area,summary,ingredients,steps,yield_text,version,sample,updated_at) VALUES('demo','Test','recipe','bar','','','','',1,0,1)").run();
  const interrupted={...db,batch:stmts=>db.batch([...stmts,db.prepare('INSERT INTO missing_table VALUES(1)')])};
  await assert.rejects(retireLocalRecipes(interrupted));
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM materials WHERE kind='recipe'").first('n'),1);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM settings WHERE id='local-recipes-retired-v1'").first('n'),0);
  await retireLocalRecipes(db);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM materials WHERE kind='recipe'").first('n'),0);
});

test('checklists retain department, approval and token restrictions when recipe editing is closed',async t=>{
  const {DB,ok,request,register}=fixture(t);
  for(const id of ['owner','chef','line'])await register(id);
  await register('fest','fest');await ok('owner','role',{id:'chef',role:'barChef'});
  const data={id:crypto.randomUUID(),kind:'checklist',area:'bar',title:'Test',steps:'Test'};
  await ok('chef','material',data);
  const patch={...data,edit:true,version:1,steps:'Test edit'};
  for(const who of ['line','fest'])assert.equal((await request(who,'material',patch)).status,403);
  assert.equal((await request('chef','material',{...patch,area:'kitchen'})).status,403);
  const token='okb_'+'a'.repeat(64),grant=crypto.randomUUID();
  await ok('owner','grants/request',{id:grant,name:'Тестовый ассистент',channel:'api',days:7,scopes:['chat.read'],account:'chef'});
  await ok('owner','grants/claim',{id:grant,digest:await sha256(token)});
  assert.equal((await request('owner','material',patch,{'X-Okta-Token':token})).status,403);
  const roles=(await ok('owner','state')).role_catalog;
  await ok('owner','role/profile',{...roles.barChef,permissions:[]});
  assert.equal((await request('chef','material',patch)).status,403);
  assert.equal((await ok('line','material?id='+data.id)).steps,data.steps);
});

test('the distribution source excludes the former recipe catalog and saved edits',async()=>{
  const {existsSync,readFileSync}=await import('node:fs');
  assert.equal(existsSync(new URL('../src/server/recipe-data/catalog.json',import.meta.url)),false);
  const preset=JSON.parse(readFileSync(new URL('../deploy/reg-ru/workspace-settings.json',import.meta.url)));
  assert.equal(Object.hasOwn(preset,'recipe_edits'),false);
  assert.equal(Object.hasOwn(preset,'home_material_selections'),false);
});
