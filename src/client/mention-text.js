// Textarea selections use UTF-16 offsets, including when an emoji precedes a name.
export function moveSpans(previous,next,spans,caret){
  if(previous===next)return spans;
  let start=0,oldEnd=previous.length,newEnd=next.length;
  const oldCaret=previous.length-(next.length-caret);
  const atCaret=Number.isInteger(caret)&&caret>=0&&caret<=next.length&&oldCaret>=0&&previous.slice(oldCaret)===next.slice(caret);
  if(atCaret){oldEnd=oldCaret;newEnd=caret;}
  while(start<oldEnd&&start<newEnd&&previous[start]===next[start])start++;
  if(!atCaret)while(oldEnd>start&&newEnd>start&&previous[oldEnd-1]===next[newEnd-1]){oldEnd--;newEnd--;}
  return spans.flatMap(s=>{
    if(s.start+s.label.length+1<=start)return [s];
    if(s.start>=oldEnd)return [{...s,start:s.start+newEnd-oldEnd}];
    return [];
  });
}
export function mentionQuery(text,caret,spans){
  if(caret==null)return null;
  // Match a word boundary. Addresses such as name@example.com stay plain text.
  const match=/(?:^|[\s([{«"'—,;:!?])@([\p{L}\p{M}\p{N}_.’'\-]*(?: [\p{L}\p{M}\p{N}_.’'\-]+){0,4})$/u.exec(text.slice(0,caret));
  if(!match)return null;
  const start=caret-match[1].length-1;
  if(spans.some(s=>start>=s.start&&start<s.start+s.label.length+1))return null;
  return {start,end:caret,query:match[1]};
}
export function normalizedMessage(draft){
  const trimmed=draft.text.trimStart(),offset=draft.text.length-trimmed.length;
  return {body:trimmed.trimEnd(),mentions:draft.mentions.map(s=>({...s,start:s.start-offset}))};
}
