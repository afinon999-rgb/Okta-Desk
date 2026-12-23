// Only explicit provider rejections enter the delayed queue. Lost responses do not.
export const chatRetryLife=3600000, chatRetryAttempts=6;
export function providerRetryAt(response,now=Date.now()){
  const raw=response.headers.get('Retry-After')?.trim();
  const seconds=/^\d+$/.test(raw||'');
  const delay=seconds?Number(raw)*1000:Date.parse(raw)-now;
  // An overflowing but syntactically valid delay exceeds our recovery lifetime;
  // it is not a malformed header permitting an earlier fallback retry.
  if(seconds&&!Number.isFinite(delay))return Infinity;
  return now+Math.max(response.status===429?60000:30000,Number.isFinite(delay)?delay:0);
}
export function nextChatRetry(now,earliest,attempt,expires){
  if(attempt>=chatRetryAttempts)return null;
  const due=Math.max(earliest,now+Math.min(900000,30000*2**attempt)*(1+Math.random()*.2));
  return due<expires?due:null;
}
