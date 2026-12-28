import test from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {stateResponse} from '../src/server/state-response.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

for(const format of ['brew','fest'])test(format+' staff state transfers less data without changing permissions or decoded JSON',async t=>{
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@desk.test',OKTA_OWNER_SCHEDULE_URL:'https://docs.google.com/spreadsheets/d/example/edit?usp=drivesdk'};
  t.after(()=>DB.close());
  function call(id,path,encoding,body){
    const headers={'Content-Type':'application/json'};
    if(id)Object.assign(headers,{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@desk.test'});
    if(encoding)headers['Accept-Encoding']=encoding;
    return handleApi(new Request('https://desk.test/api/'+path,{headers,method:body?'POST':'GET',body:JSON.stringify(body)}),env);
  }
  for(const id of ['owner',...Array.from({length:42},(_,i)=>'staff'+i)]){
    const result=await call(id,'format/choose','gzip',{...registrationDetails(id+'@desk.test',format),format,role:'barista'});
    assert.equal(result.status,200);assert(!result.headers.has('Content-Encoding'));
    await approveFixture(DB,id);
  }
  const path='state?region=kmv&tasks=venue&home_pins=0&home=1&materials=cards&chat=1';
  const guest=await call(null,path,'gzip');
  assert.equal(guest.status,401);assert(!guest.headers.has('Content-Encoding'));
  for(const id of ['staff1','owner']){
    const plain=await call(id,path),packed=await call(id,path,'br, GZip; q=0.8');
    for(const res of [plain,packed]){
      assert.equal(res.status,200);
      assert.equal(res.headers.get('Content-Type'),'application/json');
      assert.equal(res.headers.get('Cache-Control'),'no-store');
      assert.equal(res.headers.get('Vary'),'Accept-Encoding');
      assert.equal(res.headers.get('X-Content-Type-Options'),'nosniff');
    }
    assert(!plain.headers.has('Content-Encoding'));
    assert.equal(packed.headers.get('Content-Encoding'),'gzip');
    const before=Buffer.from(await plain.arrayBuffer()),after=Buffer.from(await packed.arrayBuffer());
    assert(after.length<before.length*.7,after.length+' vs '+before.length);
    assert.deepEqual(gunzipSync(after),before);
    const data=JSON.parse(before);
    assert.equal(data.viewer.active_format,format);
    assert.equal(data.viewer.schedule_sheet_url,id==='owner'&&format==='brew'?env.OKTA_OWNER_SCHEDULE_URL:undefined);
  }
});

test('identity stays available for small snapshots, unsupported clients, pending registration and private link parameters',async()=>{
  const large={viewer:{staff_access:true},data:'Пример'.repeat(1000)};
  const identity=async(encoding,data=large)=>{
    const res=await stateResponse(new Request('https://desk.test/api/state',{headers:{'Accept-Encoding':encoding}}),data);
    assert(!res.headers.has('Content-Encoding'));assert.deepEqual(await res.json(),data);
  };
  for(const value of ['br','gzip;q=0','gzip ; q=0.000, *;q=1','gzip, gzip;q=0','gzip;q=2','xgzip'])await identity(value);
  await identity('gzip',{viewer:large.viewer});
  await identity('gzip',{...large,viewer:{staff_access:false,mailbox_code:'test'}});
  await identity('gzip',{...large,viewer:{staff_access:true,schedule_sheet_url:'https://docs.google.com/spreadsheets/d/example/edit?resourcekey=test'}});
});
