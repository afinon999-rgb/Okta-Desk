import assert from 'node:assert/strict';
import test from 'node:test';
import {chatSymbol} from '../src/client/chat-symbol.js';
import {topicEmoji} from '../src/topics.js';

test('built-in chat symbols accept API materialized defaults and preserve custom choices',()=>{
  for(const topic of [{id:'handover',area:'all'},{id:'bar',area:'bar'},{id:'kitchen',area:'kitchen'},{id:'service',area:'service'},{id:'announcements',official:true},{id:'dept:brew:kitchen',area:'kitchen'}]){
    assert.ok(chatSymbol(topic));
    assert.equal(chatSymbol({...topic,emoji:topicEmoji(topic)}),chatSymbol(topic));
    assert.equal(chatSymbol({...topic,emoji:'🐙'}),null);
  }
  for(const topic of [{id:'custom',area:'bar'},{id:'private:1',kind:'private_group',area:'all'},{id:'okta-cooks',area:'kitchen',emoji:'🐙'}])assert.equal(chatSymbol(topic),null);
});
