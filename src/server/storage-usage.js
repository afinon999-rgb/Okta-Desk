import {check,list} from './common.js';

// The owner reserved 840 decimal GB for the application. This is a planning
// threshold, not a value read from REG.RU's billing API.
const budget=840_000_000_000;
const snapshots=new WeakMap();
export async function storageUsage(db,viewer,{manual=false,now=Date.now()}={}){
  check(viewer.is_owner&&viewer.staff_access,'Объём вложений доступен владельцу.',403);
  const cached=snapshots.get(db);
  if(!manual&&cached&&now-cached.checked_at<30*60000)return cached;
  const rows=await list(db.prepare(`SELECT CASE e.kind WHEN 'direct-video' THEN 'chat' WHEN 'support-attachments' THEN 'support' WHEN 'invoices' THEN 'invoices' WHEN 'writeoff' THEN 'writeoffs' WHEN 'training' THEN 'training' ELSE 'other' END category,
      SUM(f.size) bytes FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
      WHERE f.object_key IS NOT NULL AND e.kind NOT IN ('upload-session','segmented-file','training-files') GROUP BY category
    UNION ALL SELECT 'chat',SUM(size) FROM chat_files
    UNION ALL SELECT 'chat',SUM(size) FROM direct_voice_notes
    UNION ALL SELECT 'support',SUM(size) FROM support_reports WHERE object_key IS NOT NULL`));
  const groups={invoices:0,writeoffs:0,chat:0,training:0,support:0,other:0};
  for(const row of rows)groups[row.category]+=row.bytes||0;
  const used=Object.values(groups).reduce((sum,n)=>sum+n,0);
  const result={groups,used,budget,warning:used>=budget*.8,checked_at:now};
  snapshots.set(db,result);return result;
}
