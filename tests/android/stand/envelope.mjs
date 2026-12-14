// Test transport adapter. The protected controller makes the actual Google send.
import { writeFileSync, readFileSync } from 'node:fs';
const directory = process.env.STAND_TEMP;
let messages = 0;
const transport = globalThis.fetch;
globalThis.fetch = async (url,options={})=>{
  if(url==='https://oauth2.googleapis.com/token'){
    return Response.json({access_token:'synthetic-transport-for-test-only',expires_in:600});
  }
  if(url==='https://fcm.googleapis.com/v1/projects/okta-desk-3de1e/messages:send'){
    const {message}=JSON.parse(options.body);
    const kind=message.data.reconcile==='1'?'read':(++messages===1?'awake':'asleep');
    writeFileSync(directory+'/'+kind+'.json',JSON.stringify(message),{mode:0o600,flag:'wx'});
    return Response.json({name:'queued-for-encrypted-test-delivery'});
  }
  if(typeof url==='string' && url.startsWith('https://fcm.googleapis.com/') &&
     url===readFileSync(directory+'/browser-target','utf8') && options.redirect==='manual')return transport(url,options);
  throw Error('External requests are disabled on the fixture server');
};
