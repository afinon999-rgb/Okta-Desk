import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../src/client/viewport.js',import.meta.url),'utf8')
 .replace("import { useLayoutEffect } from 'react';",'').replace('export function','function');
function fixture(installed=true){
 const events=new Map(),attributes=new Map(),styles=new Map(),frames=[];
 let available=793,safeTop=59,editing=false,cleanup,removed=false;
 const edge={setAttribute:()=>{},getBoundingClientRect:()=>({height:available}),remove:()=>{removed=true;}};
 const root={clientWidth:393,clientHeight:793,append:()=>{},style:{setProperty:(k,v)=>styles.set(k,v),removeProperty:k=>styles.delete(k)},
  toggleAttribute:(k,v)=>attributes.set(k,v),removeAttribute:k=>attributes.delete(k)};
 const listen={addEventListener:(k,fn)=>events.set(k,fn),removeEventListener:k=>events.delete(k)};
 const viewport={height:793,scale:1,offsetTop:0,...listen};
 const document={documentElement:root,createElement:()=>edge,activeElement:{matches:()=>editing,closest:()=>null},querySelector:()=>null,...listen};
 const window={innerHeight:793,visualViewport:viewport,screen:{width:393,height:852},CSS:{supports:()=>true},
  matchMedia:()=>({matches:installed}),getComputedStyle:()=>({paddingTop:safeTop+'px'}),...listen};
 vm.runInNewContext(source+'\nuseMobileViewport();',{document,window,useLayoutEffect:fn=>{cleanup=fn();},performance:{now:()=>0},
  requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame:()=>{},setTimeout:()=>1,clearTimeout:()=>{}});
 const measure=()=>{events.get('resize')({type:'resize'});while(frames.length)frames.shift()();};
 return {root,viewport,window,attributes,styles,events,measure,available:v=>{available=v;},safeTop:v=>{safeTop=v;},editing:v=>{editing=v;},stop:()=>{cleanup();assert.equal(removed,installed);}};
}
test('legacy installed Apple reserved top band never extends the available viewport',()=>{
 const f=fixture();
 assert.equal(f.attributes.get('data-system-inset-reserved'),true);
 assert.equal(f.styles.get('--visible-height'),'793px');
 f.editing(true);f.viewport.height=390;f.viewport.offsetTop=20;f.measure();
 assert.equal(f.attributes.get('data-system-inset-reserved'),false);
 assert.equal(f.styles.get('--visible-height'),'390px');
 f.editing(false);f.measure();assert.equal(f.attributes.get('data-viewport-pan'),true);
 f.viewport.height=793;f.viewport.offsetTop=0;f.measure();
 assert.equal(f.attributes.get('data-system-inset-reserved'),true);
 f.available(852);f.measure();assert.equal(f.attributes.get('data-system-inset-reserved'),false);
 assert.equal(f.styles.get('--visible-height'),'852px');
 // All API heights are stale, but the independent CSS edge remains accessible.
 f.available(793);f.safeTop(0);f.measure();assert.equal(f.attributes.get('data-system-inset-reserved'),false);
 f.safeTop(59);f.window.screen.width=430;f.measure();assert.equal(f.attributes.get('data-system-inset-reserved'),false);
 f.window.screen.width=393;
 const browser=fixture(false);assert.equal(browser.attributes.get('data-system-inset-reserved'),false);browser.stop();
 f.available(750);f.measure();assert.equal(f.attributes.get('data-system-inset-reserved'),false);
 f.available(793);f.viewport.scale=1.25;f.viewport.height=793/1.25;f.measure();
 assert.equal(f.attributes.get('data-viewport-pan'),false);
 f.viewport.scale=1;f.viewport.height=793;f.measure();assert.equal(f.attributes.get('data-system-inset-reserved'),true);
 f.stop();assert.equal(f.attributes.has('data-system-inset-reserved'),false);
 assert.equal(f.events.has('visibilitychange'),false);
});
test('new home-screen installs use standard status-bar behavior while retaining standalone support and viewport coverage',()=>{
 const html=readFileSync(new URL('../src/index.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/apple-mobile-web-app-status-bar-style/);
 assert.match(html,/<meta name="apple-mobile-web-app-capable" content="yes"/);
 assert.match(html,/viewport-fit=cover/);assert.match(html,/<link rel="manifest"/);
 assert.match(html,/<meta name="theme-color"/);
});

test('installed iPhone portrait labels have one exact compact bottom inset without changing target size',()=>{
 const css=readFileSync(new URL('../src/client/workspace.css',import.meta.url),'utf8');
 const compact=css.slice(css.indexOf('/* Keep compact navigation'),css.indexOf('.push-setting,.push-setting>section'));
 assert.match(compact,/@media \(max-width:760px\) and \(orientation:portrait\)/);
 const rules=[...compact.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([,selector,body])=>[selector.trim(),body.trim()]);
 assert.deepEqual(rules,[
  ['[data-installed-iphone]:not([data-viewport-pan]) .mobile-nav','background:var(--canvas);border-top:0;padding-top:0'],
  ['[data-installed-iphone]:not([data-viewport-pan]) .mobile-nav button','gap:1px'],
  ['[data-installed-iphone]:not([data-viewport-pan]) .mobile-nav .mobile-nav-icon','height:24px;min-height:24px'],
  [':is([data-installed-iphone],[data-iphone-safari-nav]):not([data-viewport-pan]) .mobile-nav','padding-bottom:min(16px,env(safe-area-inset-bottom,0px))'],
  [':is([data-installed-iphone],[data-iphone-safari-nav]):not([data-viewport-pan]) .mobile-nav button','justify-content:flex-end;padding-bottom:0'],
  [':is([data-installed-iphone],[data-iphone-safari-nav]):not([data-viewport-pan]) .mobile-nav button>span','white-space:normal;overflow-wrap:anywhere'],
  ['[data-nav-native-inset-reserved]:not([data-viewport-pan]) .mobile-nav','padding-bottom:2px'],
 ]);
 assert.doesNotMatch(compact,/transform:|position:|safe-area-inset-(?:top|right|left)/);
 assert.match(css,/\.mobile-nav button \{min-width:0;min-height:44px/);
});

test('only proven external iPhone top reservation removes the duplicate header inset',()=>{
 const css=readFileSync(new URL('../src/client/workspace.css',import.meta.url),'utf8');
 assert.match(css,/@media \(max-width:760px\) and \(orientation:portrait\) \{\s*\[data-installed-iphone\]\[data-system-inset-reserved\]:not\(\[data-viewport-pan\]\) \.board-header \{padding-top:0\}/);
 assert.doesNotMatch(css,/data-iphone-nav-auto/);
 const source=readFileSync(new URL('../src/client/viewport.js',import.meta.url),'utf8');
 assert.match(source,/useLayoutEffect\(\(\) =>/);assert.doesNotMatch(source,/useEffect/);
});

test('external top reservation never consumes the independent iPhone bottom indicator',()=>{
 const css=readFileSync(new URL('../src/client/workspace.css',import.meta.url),'utf8');
 assert.match(css,/\[data-system-inset-reserved\]:not\(\[data-installed-iphone\]\) #session-check \.launch-nav \{padding-bottom:0\}/);
 assert.match(css,/\[data-installed-iphone\] #session-check \.launch-nav \{position:absolute\}/);
 assert.doesNotMatch(css,/\[data-installed-iphone\]\[data-system-inset-reserved\][^{]*\.mobile-nav\s*\{/);
 assert.match(css,/#session-check \.launch-nav \{padding-bottom:min\(16px,env\(safe-area-inset-bottom,0px\)\)\}/);
});
