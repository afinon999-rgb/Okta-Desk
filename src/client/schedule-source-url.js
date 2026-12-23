export function checkedScheduleUrl(value){
  try{const u=new URL(value);if(u.origin==='https://docs.google.com'&&!u.username&&!u.password&&/^\/spreadsheets\/d\/(?:[A-Za-z0-9_-]+\/(?:edit|view|preview|pubhtml)|e\/[A-Za-z0-9_-]+\/pubhtml)$/.test(u.pathname))return u.href;}catch{}
  return '';
}
export function scheduleAccessUrl(value){
  const checked=checkedScheduleUrl(value);if(!checked)return '';
  const u=new URL(checked),safe=new URL(u.origin+u.pathname),fragment=new URLSearchParams(u.hash.slice(1));
  const gid=u.searchParams.get('gid')??fragment.get('gid'),key=u.searchParams.get('resourcekey');
  if(/^\d{1,20}$/.test(gid||''))safe.searchParams.set('gid',gid);
  if(u.pathname.endsWith('/pubhtml')&&/^\d{1,20}$/.test(gid||'')&&u.searchParams.get('single')==='true')safe.searchParams.set('single','true');
  if(/^[A-Za-z0-9_-]{1,180}$/.test(key||''))safe.searchParams.set('resourcekey',key);
  return safe.href;
}
export const scheduleAccountChooser=value=>{const safe=scheduleAccessUrl(value);return safe?'https://accounts.google.com/AccountChooser?continue='+encodeURIComponent(safe):'';};
