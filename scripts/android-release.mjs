import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import {legacyAndroidId,mobileAndroidId} from '../src/mobile-install.js';

const android='http://schemas.android.com/apk/res/android';
const noString=0xffffffff;
function ensure(ok,message='Invalid compiled Android manifest'){
  if(!ok)throw new Error(message);
}

// AndroidManifest.xml in a packaged APK is a compiled Android resource. Read its
// root element so release metadata comes from the signed bytes being downloaded.
function readApkVersion(bytes){
  const entries=unzipSync(bytes,{filter:f=>f.name==='AndroidManifest.xml'&&f.originalSize<=1024*1024});
  ensure(entries['AndroidManifest.xml']);
  const xml=Buffer.from(entries['AndroidManifest.xml']);
  ensure(xml.length>=8&&xml.readUInt16LE(0)===3&&xml.readUInt32LE(4)===xml.length);
  let strings;
  for(let pos=xml.readUInt16LE(2);pos+8<=xml.length;){
    const type=xml.readUInt16LE(pos),header=xml.readUInt16LE(pos+2),size=xml.readUInt32LE(pos+4);
    ensure(header>=8&&size>=header&&pos+size<=xml.length);
    const chunk=xml.subarray(pos,pos+size);
    if(type===1){
      ensure(!strings&&header>=28);
      const count=chunk.readUInt32LE(8),start=chunk.readUInt32LE(20),utf8=(chunk.readUInt32LE(16)&0x100)!==0;
      ensure(header+4*count<=start&&start<=size);
      strings=index=>{
        ensure(index<count);
        let at=start+chunk.readUInt32LE(header+4*index);
        // A string length occupies one or two units. UTF-8 pools include
        // both the UTF-16 character count and the encoded byte count.
        function length(){
          const first=utf8?chunk.readUInt8(at):chunk.readUInt16LE(at);
          at+=utf8?1:2;
          const flag=utf8?0x80:0x8000;
          if(first<flag)return first;
          if(utf8)return (first-flag)*256+chunk.readUInt8(at++);
          const second=chunk.readUInt16LE(at);at+=2;return (first-flag)*65536+second;
        }
        let bytes=length();
        if(utf8)bytes=length();else bytes*=2;
        const end=at+bytes;
        ensure(end<=size);
        return chunk.toString(utf8?'utf8':'utf16le',at,end);
      };
    }else if(type===0x102){
      ensure(strings&&header+20<=size&&strings(chunk.readUInt32LE(header+4))==='manifest');
      const base=header+chunk.readUInt16LE(header+8),step=chunk.readUInt16LE(header+10),count=chunk.readUInt16LE(header+12);
      ensure(base>=header+20&&step>=20&&base+step*count<=size);
      let packageName,versionCode,versionName,versionCodeMajor=0;
      for(let i=0;i<count;i++){
        const at=base+i*step,ns=chunk.readUInt32LE(at),name=strings(chunk.readUInt32LE(at+4));
        const format=chunk.readUInt8(at+15),value=chunk.readUInt32LE(at+16);
        if(ns===noString&&name==='package'&&format===3)packageName=strings(value);
        if(ns===noString||strings(ns)!==android)continue;
        if(name==='versionCode'&&(format===16||format===17))versionCode=value;
        if(name==='versionCodeMajor')versionCodeMajor=value;
        if(name==='versionName'&&format===3)versionName=strings(value);
      }
      ensure([legacyAndroidId,mobileAndroidId].includes(packageName)&&versionCode>0&&versionCode<=2100000000&&versionCodeMajor===0&&
        typeof versionName==='string'&&/^\d+\.\d+\.\d+$/.test(versionName),'Unexpected Android package or version');
      return {versionCode,versionName,packageName};
    }
    pos+=size;
  }
  throw new Error('APK has no compiled manifest element');
}
export function packageInstaller(item,bytes,signer,verifiedPackage=legacyAndroidId){
  const checksum=createHash('sha256').update(bytes).digest(),sha256=checksum.toString('hex'),size=bytes.length;
  ensure(item.sha256===sha256&&item.scan?.sha256===sha256&&item.scan.detections===0&&
    typeof signer==='string'&&/^[a-f0-9]{64}$/.test(signer)&&item.signerSha256===signer,
    'Android installer differs from the scanned release');
  const {versionCode,versionName,packageName}=readApkVersion(bytes);
  ensure(verifiedPackage===packageName&&(item.packageName??legacyAndroidId)===packageName&&item.file==='Okta-Desk-'+versionName+'.apk'&&
    (item.versionName===undefined||item.versionName===versionName)&&(item.versionCode===undefined||item.versionCode===versionCode)&&
    (item.size===undefined||item.size===size),'Android release metadata differs from the packaged APK');
  return {file:item.file,versionCode,versionName,sha256,size,digest:checksum.toString('base64'),body:bytes.toString('base64')};
}
