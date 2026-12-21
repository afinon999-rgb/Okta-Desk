import React from 'react';
import {RefreshCw} from 'lucide-react';
export function DriveRefresh({label,...props}){
  return <button type="button" className="drive-refresh" aria-label={label} title={label} {...props}>
    <span className="drive-refresh-caption" aria-hidden="true">Обновить</span>
    <span className="drive-refresh-circle"><RefreshCw size={19} aria-hidden="true"/></span>
  </button>;
}
