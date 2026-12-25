import React from 'react';
import {PhotoViewer} from './photo-viewer.jsx';
import {canDownloadWorkFiles} from '../roles.js';
export default function WriteoffPhoto({file,viewer,close}){
 const original=canDownloadWorkFiles(viewer),src=(original?'/api/attachment?id=':'/api/media-preview?id=')+encodeURIComponent(file.id);
 return <PhotoViewer src={src} name="Фото списания" mime={file.mime} original={original} download={original?src+'&download=1':undefined} downloadName={file.name} onClose={close}/>;
}
