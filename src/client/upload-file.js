import {fileType} from '../collections.js';
const extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/heic':'heic','image/heif':'heif','image/avif':'avif','video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm'};
// Camera pickers can disagree on the name and MIME. Only known signatures select a canonical declaration.
// This does not certify the file; the server still checks the entire container and hash.
export async function prepareUploadFile(file){
  const b=new Uint8Array(await file.slice(0,1024).arrayBuffer()),text=(a,z)=>String.fromCharCode(...b.subarray(a,z));
  let mime=fileType(file.name,file.type);
  if(b[0]===137&&text(1,4)==='PNG')mime='image/png';
  else if(b[0]===255&&b[1]===216&&b[2]===255)mime='image/jpeg';
  else if(text(0,4)==='RIFF'&&text(8,12)==='WEBP')mime='image/webp';
  else if(['GIF87a','GIF89a'].includes(text(0,6)))mime='image/gif';
  else if(b[0]===26&&b[1]===69&&b[2]===223&&b[3]===163)mime='video/webm';
  else if(text(4,8)==='ftyp'){
    const end=Math.min(new DataView(b.buffer).getUint32(0),b.length),brands=[];
    for(let i=8;i+4<=end;i+=4)if(i!==12)brands.push(text(i,i+4));
    if(brands.some(x=>['avif','avis'].includes(x)))mime='image/avif';
    else if(brands.some(x=>['heic','heix','hevc','hevx'].includes(x)))mime='image/heic';
    else if(brands.some(x=>['mif1','msf1'].includes(x)))mime='image/heif';
    else if(brands.includes('qt  '))mime='video/quicktime';
    else if(brands.some(x=>/^(isom|iso[2-9]|mp4[12v]|avc1|M4V |MSNV|dash|3gp.)$/.test(x)))mime='video/mp4';
  }
  const suffix=extension[mime];
  if(!suffix)return {file,mime};
  const stem=(file.name||'camera').replace(/\.[^.]*$/,'').replace(/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'_').trim().slice(0,160)||'camera';
  const originalExtension=/\.([a-z0-9]+)$/i.exec(file.name)?.[1];
  const name=originalExtension&&fileType(file.name,'')===mime&&file.name.length<=200&&!/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(file.name)?file.name:stem+'.'+suffix;
  return {mime,file:file.name===name&&file.type===mime?file:new File([file],name,{type:mime,lastModified:file.lastModified})};
}
