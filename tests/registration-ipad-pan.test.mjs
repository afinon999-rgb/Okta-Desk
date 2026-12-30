import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../src/client/viewport.js',import.meta.url),'utf8')
  .replace("import { useLayoutEffect } from 'react';",'').replace('export function','function');
for(const mode of ['iPad','MacIntel','iPhone','Android','other field','zoom','no clipping','partial pan','hidden','standalone']){
  test('registration note while keyboard is open: '+mode,()=>{
    const frames=[],styles=new Map(),scrolls=[],events=new Map(),secondary=new Map();
    const viewport={height:715,scale:mode==='zoom'?1.1:1,offsetTop:mode==='partial pan'?280:337,pageTop:344,
      addEventListener:(type,fn)=>secondary.set(type,fn)};
    const win={navigator:{userAgent:mode==='iPhone'||mode==='Android'?mode:mode==='MacIntel'?'Safari':'iPad',
        platform:mode,maxTouchPoints:5,standalone:mode==='standalone'},
      CSS:{supports:()=>true},visualViewport:viewport,scrollY:337,scrollX:9,
      addEventListener:(type,fn)=>events.set(type,fn),scrollTo:(x,y)=>{scrolls.push([x,y]);win.scrollY=y;}};
    const root={clientWidth:820,clientHeight:1052,append(){},style:{setProperty:(key,val)=>styles.set(key,val)},toggleAttribute(){}};
    const form={getBoundingClientRect:()=>({height:715,top:mode==='no clipping'?0:337-win.scrollY})};
    const doc={documentElement:root,hidden:mode==='hidden',activeElement:{
        matches:sel=>sel==='textarea,input,[contenteditable=true]'||sel==='.email-screen textarea[name="note"]'&&mode!=='other field',
        closest:sel=>sel==='.email-screen'?form:null},
      addEventListener(){},createElement:()=>({setAttribute(){},getBoundingClientRect:()=>({height:1052})})};
    vm.runInNewContext(source+'\nuseMobileViewport();',{document:doc,window:win,useLayoutEffect:fn=>fn(),
      performance:{now:()=>0},requestAnimationFrame:fn=>frames.push(fn),setTimeout:()=>1,clearTimeout(){}});
    const flush=()=>{while(frames.length)frames.shift()();};
    flush();assert.deepEqual(scrolls,[]);
    const enabled=mode==='iPad'||mode==='MacIntel';
    // The second displacement changed scrollY and the form, but not visualViewport.pageTop.
    for(const y of [344,368]){
      win.scrollY=y;
      if(y===344)secondary.get('scroll')({type:'scroll'});else events.get('scroll')?.({type:'scroll'});
      flush();
      assert.equal(win.scrollY,enabled?337:y);
      if(enabled)assert.equal(form.getBoundingClientRect().top,0);
    }
    assert.deepEqual(scrolls,enabled?[[9,337],[9,337]]:[]);
    if(enabled){
      assert.equal(styles.get('--visible-top'),'337px');
      // Safari can also commit a residual root offset after the final resize.
      doc.querySelector=sel=>sel==='.email-screen'?form:null;
      viewport.height=1052;viewport.offsetTop=0;win.scrollY=0;
      secondary.get('resize')({type:'resize'});flush();
      form.getBoundingClientRect=()=>({height:1052,top:-win.scrollY});
      win.scrollY=71;events.get('scroll')({type:'scroll'});flush();
      assert.equal(win.scrollY,0);
      doc.activeElement=null;
      win.scrollY=71;events.get('scroll')({type:'scroll'});flush();
      assert.equal(win.scrollY,0);
      assert.equal(styles.get('--visible-top'),'0px');
    }
  });
}
