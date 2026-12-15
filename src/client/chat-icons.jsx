import React from 'react';

function Contour({children,size=24,...props}){
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...props}>{children}</svg>;
}
export function ChatPlane(props){return <Contour {...props}><path d="m21 3-6.1 17.2a.7.7 0 0 1-1.3.1L10 14 3.7 10.4a.7.7 0 0 1 .1-1.3L21 3Z" fill="currentColor" fillOpacity=".12"/><path d="m10 14 6-6M10 14l-1 5 3.1-2.1"/></Contour>;}
export function ChatClip(props){return <Contour {...props}><path d="m9 13.5 6.7-6.7a2.1 2.1 0 0 1 3 3l-9.2 9.1a4 4 0 0 1-5.7-5.7l9.1-9.1a2.9 2.9 0 0 1 4.1 0"/><path d="m7.3 14.8 7.4-7.3" opacity=".55"/></Contour>;}
export function ChatSticker(props){return <Contour {...props}><path d="M13.5 21H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v6.5L13.5 21Z"/><path d="M13 21v-4a4 4 0 0 1 4-4h4"/><path d="M8 8h.01M14 8h.01M8 11.5c1.6 1.5 3.4 1.5 5 0"/></Contour>;}
export function ChatSmile(props){return <Contour {...props}><circle cx="12" cy="12" r="9"/><path d="M8 9h.01M16 9h.01" strokeWidth="2.6"/><path d="M7.8 13.5c.8 2 2.2 3 4.2 3s3.4-1 4.2-3"/></Contour>;}
