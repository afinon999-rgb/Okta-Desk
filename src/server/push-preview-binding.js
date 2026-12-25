import {list,sha256} from './common.js';
const chat=event=>['message','mention'].includes(event?.kind);
const identity=(member,proof,event,nonce)=>JSON.stringify(['push-preview/1',member,proof,event.kind,event.seq,event.path,event.category||'',nonce]);
async function key(env){return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',new TextEncoder().encode('Okta-Desk preview signing key/1:'+env.OKTA_PUSH_PRIVATE_KEY)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
export async function previewBinding(env,device,event){
 if(!chat(event)||!env.OKTA_PUSH_PRIVATE_KEY)return undefined;
 const proof=await sha256(JSON.stringify([device.endpoint,device.p256dh,device.auth])),nonce=crypto.randomUUID();
 const mac=await crypto.subtle.sign('HMAC',await key(env),new TextEncoder().encode(identity(device.member_id,proof,event,nonce)));
 return nonce+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function boundPreviewDevice(db,member,proof){
 if(typeof proof!=='string'||!/[a-f0-9]{64}/.test(proof)||proof.length!==64)return null;
 const devices=await list(db.prepare('SELECT endpoint,p256dh,auth FROM mention_push_devices WHERE member_id=? LIMIT 1000').bind(member));
 for(const row of devices)if(await sha256(JSON.stringify([row.endpoint,row.p256dh,row.auth]))===proof)return proof;
 return null;
}
export async function validPreviewBinding(env,member,proof,event){
 if(!proof||!env.OKTA_PUSH_PRIVATE_KEY||!chat(event))return false;
 const match=/^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.([a-f0-9]{64})$/.exec(event.previewBinding||'');if(!match)return false;
 const signature=Uint8Array.from(match[2].match(/../g),b=>parseInt(b,16));
 return crypto.subtle.verify('HMAC',await key(env),signature,new TextEncoder().encode(identity(member,proof,event,match[1])));
}

export async function deliveryBindingProofs(db,member){
 const devices=await list(db.prepare('SELECT endpoint,p256dh,auth FROM mention_push_devices WHERE member_id=? LIMIT 1000').bind(member));
 return Promise.all(devices.map(row=>sha256(JSON.stringify([row.endpoint,row.p256dh,row.auth]))));
}
export async function validDeliveryBinding(env,member,proofs,event){
 if(!event?.previewBinding)return false;
 for(const proof of proofs)if(await validPreviewBinding(env,member,proof,event))return true;
 return false;
}
