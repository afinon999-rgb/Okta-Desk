import test from 'node:test';
import assert from 'node:assert/strict';
import {stylesheet} from '../src/client/deferred-resource.js';
for(const mode of ['empty','valid','untimed','broken']){
  test('immutable section CSS and zero-byte resource metrics: '+mode,async ()=>{
    const links=[],href='/assets/conversation-'+({empty:'ABCD1234',valid:'ABCD1235',untimed:'ABCD1236',broken:'ABCD1237'}[mode])+'.css';
    const doc={head:{append(link){links.push(link)}},createElement(){return {remove(){this.removed=true}}}};
    const first=stylesheet(href,undefined,doc);
    if(mode==='valid')links[0].sheet={cssRules:[{}]};
    if(mode==='empty')links[0].sheet={cssRules:[]};
    if(mode==='broken')links[0].sheet={get cssRules(){throw Error('unreadable')}};
    if(mode==='empty'){
      links[0].onload();
      await assert.rejects(first,e=>e.code==='stylesheet_failed');
      assert(links[0].removed);
      const next=stylesheet(href,undefined,doc);
      assert.equal(links[1].href,href+'?retry=1');
      links[1].sheet={cssRules:[{}]};links[1].onload();await next;
      assert.equal(stylesheet(href,undefined,doc),next);
    }else{
      links[0].onload();await first;
      assert.equal(links.length,1);
      assert.equal(stylesheet(href,undefined,doc),first);
    }
  });
}
