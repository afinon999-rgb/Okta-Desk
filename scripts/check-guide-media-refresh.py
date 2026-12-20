"""Exercise GuideMedia effects and upload lifetime across parent revisions."""
import os
from pathlib import Path
import subprocess
import tempfile
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]

def verify(browser):
    with tempfile.TemporaryDirectory(prefix='okta-guide-refresh-') as work:
        bundle = Path(work) / 'guide.js'
        subprocess.run(['node', '--input-type=module', '-e', r'''
          import {build} from 'esbuild';
          const fixtures={
            './ui.jsx':`import React from 'react';export const api=(...args)=>window.request(...args);
              export const FormError=({message})=>message?<p role="alert">{message}</p>:null;
              export const IconButton=({label,onClick,disabled})=><button aria-label={label} onClick={onClick} disabled={disabled}/>;`,
            './collections.jsx':`import React from 'react';export const Attachment=({file})=><a data-file={file.id}>{file.name}</a>;
              export const upload=(...args)=>window.upload(...args);`,
            './upload-file.js':`export const prepareUploadFile=async file=>({file,mime:file.type});`,
            './chunk-upload.js':`export const cancelFileUploads=()=>window.cancelled++;
              export const forgetFileUploads=()=>{};export const progressText=()=>"Загрузка…";`
          };
          await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';
            import {flushSync} from 'react-dom';import {GuideMedia} from './src/client/guide-media.jsx';
            const root=createRoot(document.getElementById('root'));
            window.reads=[];window.posts=[];window.uploads=[];window.cancelled=0;
            window.request=(route,body)=>new Promise((resolve,reject)=>{
              if(!body)window.reads.push({route,resolve,reject});
              else {window.posts.push(body);resolve(body.action==='begin'?{ready:false,uploaded:[]}:{});}
            });
            window.upload=(id,file)=>new Promise((resolve,reject)=>window.uploads.push({id,file,resolve,reject}));
            window.renderGuide=(version,viewer={is_owner:true})=>flushSync(()=>root.render(
              <GuideMedia key="guide" card={{id:'guide',version,area:'bar',kind:'guide',steps:''}} viewer={viewer}/>));`,
            resolveDir:process.cwd(),loader:'jsx'},outfile:process.argv[1],bundle:true,format:'iife',
            plugins:[{name:'fixture',setup(p){
              p.onResolve({filter:/^\.\/(ui\.jsx|collections\.jsx|upload-file\.js|chunk-upload\.js)$/},
                a=>a.importer.endsWith('/guide-media.jsx')?{path:a.path,namespace:'fixture'}:null);
              p.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:fixtures[a.path],loader:'jsx',resolveDir:process.cwd()}));
            }}]});
        ''', str(bundle)], cwd=ROOT, check=True)
        with browser.new_context() as context:
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route('https://synthetic.test/', lambda route: route.fulfill(content_type='text/html', body='<div id="root"></div>'))
            page.goto('https://synthetic.test/')
            page.add_script_tag(path=str(bundle))
            def render(version, viewer=None):
                page.evaluate('([v,p])=>renderGuide(v,p||undefined)', [version, viewer])
            def reads(count):
                page.wait_for_function('n=>reads.length===n', arg=count)
            def resolve(index, names):
                page.evaluate('([i,names])=>reads[i].resolve({files:names.map(name=>({id:name,name}))})', [index, names])
            def files(names):
                expect(page.locator('[data-file]')).to_have_text(names)
            def fail(index):
                page.evaluate('i=>reads[i].reject(new Error("Ошибка чтения"))', index)
            def counts(posts, uploads, cancelled=0):
                assert page.evaluate('()=>[posts.length,uploads.length,cancelled]') == [posts, uploads, cancelled]
            # PDF-only instruction remains open while its parent is edited with a new file.
            render(1)
            reads(1)
            resolve(0, ['instruction.pdf'])
            files(['instruction.pdf'])
            render(2)
            reads(2)
            files(['instruction.pdf'])
            resolve(1, ['instruction.pdf', 'new.pdf'])
            files(['instruction.pdf', 'new.pdf'])
            counts(0, 0)
            # Same revision does not fetch again; stale successes and failures are ignored.
            render(2)
            render(3)
            reads(3)
            render(4)
            reads(4)
            resolve(3, ['instruction.pdf', 'new.pdf'])
            files(['instruction.pdf', 'new.pdf'])
            resolve(2, ['stale.pdf'])
            files(['instruction.pdf', 'new.pdf'])
            render(5)
            reads(5)
            render(6)
            reads(6)
            resolve(5, ['instruction.pdf', 'new.pdf'])
            fail(4)
            expect(page.get_by_role('alert')).to_have_count(0)
            # Real role predicates: employees and kitchen-only writers cannot upload here.
            for viewer in [{'role': 'barista'}, {'role': 'sousChef'}]:
                render(6, viewer)
                expect(page.locator('input[type=file]')).to_have_count(0)
                files(['instruction.pdf', 'new.pdf'])
            render(6)
            picker = page.locator('input[type=file]')
            expect(picker).to_have_count(1)
            picker.set_input_files({'name': 'pending.pdf', 'mimeType': 'application/pdf', 'buffer': b'%PDF-1.4\n%%EOF'})
            page.wait_for_function('uploads.length===1')
            expect(picker).to_be_disabled()
            # Revalidation during upload neither remounts nor repeats/cancels the upload.
            render(7)
            reads(7)
            resolve(6, ['instruction.pdf', 'new.pdf'])
            expect(picker).to_be_disabled()
            counts(1, 1)
            page.evaluate('uploads[0].reject(new Error("Ошибка загрузки"))')
            retry = page.get_by_role('button', name='Повторить загрузку')
            expect(retry).to_be_visible()
            original = page.evaluate('posts[0]')
            render(8)
            reads(8)
            fail(7)
            expect(page.get_by_role('alert')).to_have_text(['Ошибка чтения', 'Ошибка загрузки'])
            files(['instruction.pdf', 'new.pdf'])
            render(9)
            reads(9)
            resolve(8, ['instruction.pdf', 'new.pdf'])
            expect(page.get_by_role('alert')).to_have_text(['Ошибка загрузки'])
            expect(retry).to_be_visible()
            counts(1, 1)
            retry.click()
            page.wait_for_function('uploads.length===2')
            assert page.evaluate('posts[1]') == original
            assert page.evaluate('uploads[0].id===uploads[1].id && uploads[0].file===uploads[1].file')
            page.evaluate('uploads[1].resolve()')
            reads(10)
            resolve(9, ['instruction.pdf', 'new.pdf', 'pending.pdf'])
            files(['instruction.pdf', 'new.pdf', 'pending.pdf'])
            expect(page.get_by_role('alert')).to_have_count(0)
            expect(retry).to_have_count(0)
            expect(page.locator('.selected-files')).to_have_count(0)
            counts(3, 2)
            assert page.evaluate('posts[2].action') == 'publish'
            assert not errors, errors
    print('GuideMedia: parent revision, stale reads, rights, pending upload and same-id retry passed', flush=True)

if __name__ == '__main__':
    with sync_playwright() as pw:
        for engine in ['chromium', 'webkit']:
            options = {'executable_path': os.environ['CHROMIUM_PATH']} if engine == 'chromium' and os.getenv('CHROMIUM_PATH') else {}
            browser = getattr(pw, engine).launch(**options)
            try:
                verify(browser)
            finally:
                browser.close()
