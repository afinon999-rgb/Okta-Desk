// Chromium 86–92 WebViews lack at least one of these APIs.
// Install only missing APIs before evaluating the shell and its lazy imports.
function add(target,key,value){
  if(target&&typeof target[key]!=='function'){
    Object.defineProperty(target,key,{value,writable:true,configurable:true});
  }
}
add(Array.prototype,'at',function(index){
  const n=Math.trunc(+index)||0;
  const i=n<0?this.length+n:n;
  return i>=0&&i<this.length?this[i]:undefined;
});
add(Object,'hasOwn',(object,key)=>Object.prototype.hasOwnProperty.call(object,key));

// Keep the same secure-context requirement and random source as randomUUID.
// Version 4, RFC 4122 variant. Never substitute a timestamp or Math.random.
if(globalThis.isSecureContext&&typeof globalThis.crypto?.getRandomValues==='function'){
  add(globalThis.crypto,'randomUUID',function(){
    const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6]=(bytes[6]&15)|64;
    bytes[8]=(bytes[8]&63)|128;
    const hex=Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  });
}
