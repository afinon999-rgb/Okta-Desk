import {branchById,branchLabel} from '../collections.js';
import { taskUnix } from '../shared.js';
const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
const clean = s => String(s).replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/,/g,'\\,').replace(/;/g,'\\;');
const repeatRule = task => task.repeat_mode === 'daily' ? 'FREQ=DAILY' : task.repeat_mode === 'weekdays' ? 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' : null;
function fold(line) {
  const parts=[]; let part='', bytes=0;
  for(const char of line) {
    const size=new TextEncoder().encode(char).length;
    if(bytes+size>74){parts.push(part);part=' ';bytes=1;}
    part+=char; bytes+=size;
  }
  return [...parts,part].join('\r\n');
}
export function calendarFile(task, day, origin) {
  const start=taskUnix(day,task.time), rec=repeatRule(task);
  const venue=branchById(task.branch),params=new URLSearchParams({day});
  if(task.branch)params.set('branch',task.branch);
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Okta-Desk//Okta-Brew//RU','CALSCALE:GREGORIAN','METHOD:PUBLISH','BEGIN:VEVENT',
    'UID:'+task.id+'@'+new URL(origin).hostname,'DTSTAMP:'+stamp(task.updated_at),'SEQUENCE:'+task.version,
    'DTSTART:'+stamp(start),'DTEND:'+stamp(start+15*60000),'SUMMARY:'+clean(task.title),'DESCRIPTION:'+clean(task.details),
    ...(venue?['LOCATION:'+clean(venue.place+', '+venue.address)]:task.branch?['LOCATION:'+clean(branchLabel(task.branch))]:[]),
    'URL:'+origin+'/#tasks/'+encodeURIComponent(task.id)+'?'+params, ...(rec?['RRULE:'+rec]:[]), 'BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:PT0M',
    'DESCRIPTION:'+clean(task.title),'END:VALARM','END:VEVENT','END:VCALENDAR'];
  return lines.map(fold).join('\r\n')+'\r\n';
}
