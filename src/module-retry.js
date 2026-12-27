// Only static import specifiers recorded by the build can change on a manual
// retry. Positions are UTF-16 offsets into the immutable compiled JS.
export function retryModule(source,positions,attempt){
  let start=0,result='';
  for(const end of positions){
    result+=source.slice(start,end)+'?retry='+attempt;
    start=end;
  }
  return result+source.slice(start);
}
