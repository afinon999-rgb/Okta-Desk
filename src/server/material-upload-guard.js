// A bucket inspection certifies these exact upload rows. Recheck the whole set
// inside the transaction that makes a material or its attachments visible.
export function checkedUploadSet(entry,files){
  const snapshot=JSON.stringify(files.map(({id,object_key,position,name,mime,size})=>({id,object_key,position,name,mime,size})));
  return {sql:`(SELECT COUNT(*) FROM board_uploads WHERE entry_id=?)=? AND NOT EXISTS(
    SELECT 1 FROM json_each(?) checked LEFT JOIN board_uploads f
      ON f.entry_id=? AND f.id=json_extract(checked.value,'$.id')
    WHERE f.id IS NULL OR f.object_key IS NOT json_extract(checked.value,'$.object_key')
      OR f.position IS NOT json_extract(checked.value,'$.position')
      OR f.name IS NOT json_extract(checked.value,'$.name')
      OR f.mime IS NOT json_extract(checked.value,'$.mime')
      OR f.size IS NOT json_extract(checked.value,'$.size'))`,args:[entry,files.length,snapshot,entry]};
}
