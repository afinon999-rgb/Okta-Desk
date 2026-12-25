import {fileType} from './collections.js';

export const chatAlbumCount=10;
export const chatFileLimit=15*1024*1024;
const documents={txt:'text/plain',csv:'text/csv'};
export const chatFileAccept='.jpg,.jpeg,.jfif,.png,.webp,.gif,.heic,.heif,.avif,.mp4,.m4v,.mov,.webm,.pdf,.txt,.csv';
export const chatMediaAccept='.jpg,.jpeg,.jfif,.png,.webp,.gif,.heic,.heif,.avif,.mp4,.m4v,.mov,.webm';
export function chatFileType(name){
  const ext=name.split('.').at(-1)?.toLowerCase();
  return name.includes('.')&&(Object.hasOwn(documents,ext)?documents[ext]:fileType(name,''))||'';
}
export function chatMediaType(name){
  const type=name?chatFileType(name):'';
  return type.startsWith('image/')||type.startsWith('video/')?type:'';
}
