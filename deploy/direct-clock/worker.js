// This worker has no staff credentials or access to the application's database.
const dispatchUrl='https://smena-coffee-team.afinon999.chatgpt.site/api/direct/dispatch';

export async function tick(send=fetch){
  const response=await send(dispatchUrl,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000)});
  await response.body?.cancel();
  if(response.status!==204)throw Error('Okta-Desk delivery clock returned HTTP '+response.status);
}
export default {async scheduled(){await tick();}};
