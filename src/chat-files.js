import {fileType} from './collections.js';

export const chatAlbumCount=10;
export const chatFileLimit=15*1024*1024;
const documents={txt:'text/plain',csv:'text/csv'};
export const chatFileAccept='.jpg,.jpeg,.jfif,.png,.webp,.gif,.heic,.heif,.avif,.mp4,.m4v,.mov,.webm,.pdf,.txt,.csv';
// Advertise both media families to the system gallery. Actual files still pass
// the same format, size and container checks as a paste or document selection.
export const chatMediaAccept='image/*,video/*';
export function chatFileType(name){
  const ext=name.split('.').at(-1)?.toLowerCase();
  return name.includes('.')&&(Object.hasOwn(documents,ext)?documents[ext]:fileType(name,''))||'';
}
export function chatMediaType(name){
  const type=name?chatFileType(name):'';
  return type.startsWith('image/')||type.startsWith('video/')?type:'';
}

// A Live Photo export is exactly one still and its same-stem QuickTime companion.
export function livePhotoPair(files){
  if(files.length!==2)return false;
  const photo=files.find(file=>chatFileType(file.name).startsWith('image/'));
  const movie=files.find(file=>/\.mov$/i.test(file.name)&&chatFileType(file.name)==='video/quicktime');
  const stem=file=>file.name.replace(/\.[^.]*$/,'').normalize('NFC').toLowerCase();
  return Boolean(photo&&movie&&stem(photo)===stem(movie));
}
