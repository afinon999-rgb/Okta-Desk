import React from 'react';
import {Image as Picture,Play} from 'lucide-react';

// Decorative only. No thumbnail, poster or file URL is needed to draw the cover.
export function MediaCover({video=false,compact=false}){
  const Icon=video?Play:Picture;
  return <span className={'media-cover media-mist'+(video?'':' photo-mist')} aria-hidden="true">
    <span className="media-cover-action"><Icon size={20} fill={video?'currentColor':'none'}/>
      {!compact&&(video?'Смотреть':'Открыть фото')}
    </span>
  </span>;
}
