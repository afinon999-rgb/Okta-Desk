import test from 'node:test';
import assert from 'node:assert/strict';
import {sectionRetryUrl,moduleNetworkError,deferredResource} from '../src/client/deferred-resource.js';
test('module retry trusts only compiled hashed assets and only transport TypeError',()=>{
 const load=()=>import('/assets/demo-ABC12345.js');
 const doc={getElementById:()=>({textContent:JSON.stringify(['/assets/demo-ABC12345.js'])})};
 assert.equal(sectionRetryUrl(load,doc),'/assets/demo-ABC12345.js?retry=1');assert.equal(sectionRetryUrl(()=>import(/* own module */ '/assets/demo-ABC12345.js'),doc),'/assets/demo-ABC12345.js?retry=1');
 for(const source of [()=>import('https://evil.invalid/assets/demo-ABC12345.js'),()=>import('/assets/demo.js'),()=>import('/assets/other-ABC12345.js')])assert.equal(sectionRetryUrl(source,doc),null);
 assert.equal(sectionRetryUrl(load,{getElementById:()=>({textContent:'broken'})}),null);assert.equal(sectionRetryUrl(load,doc,4),null);
 assert.equal(moduleNetworkError(new TypeError('Importing a module script failed.')),true);
 for(const error of [new TypeError('undefined is not an object'),new SyntaxError('Importing a module script failed.'),new Error('Failed to fetch dynamically imported module')])assert.equal(moduleNetworkError(error),false);
});
test('program errors stay visible and ordinary successful loads coalesce',async()=>{
 let calls=0;const failure=new TypeError('undefined is not an object');const read=deferredResource(async()=>{calls++;throw failure;});
 await assert.rejects(read(),e=>e===failure);await assert.rejects(read(),e=>e===failure);assert.equal(calls,2);
 calls=0;const value={default:'ready'},good=deferredResource(async()=>{calls++;return value;});assert.deepEqual(await Promise.all([good(),good()]),[value,value]);assert.equal(calls,1);
});
