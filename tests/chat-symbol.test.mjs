import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {topicEmoji} from '../src/topics.js';

test('TopicIcon keeps the original emoji for every entry point and future topics',()=>{
  const source=readFileSync(new URL('../src/client/ui.jsx',import.meta.url),'utf8');
  const component=source.slice(source.indexOf('export function TopicIcon'),source.indexOf('function FullEmojiLibrary'));
  assert.match(component,/{topicEmoji\(topic\)}/);
  assert.doesNotMatch(source,/chatSymbol/);
  assert.doesNotMatch(component,/Symbol|svg|chat\?/);
  for(const id of ['handover','bar','kitchen','service','announcements','future-topic']){
    const topic={id,area:'all',emoji:'🐙'};
    assert.equal(topicEmoji(topic),'🐙');
  }
});
