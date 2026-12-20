"""Exercise the actual Avatar component with transparent images and load errors."""
import base64
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import zlib
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]

def transparent_png(red):
    def chunk(kind, value):
        return struct.pack('>I', len(value)) + kind + value + struct.pack('>I', zlib.crc32(kind + value))
    # Transparent pixels surrounding a single opaque pixel expose text underneath.
    rows = b''.join(b'\0' + b''.join(bytes((red, 80, 120, 255 if x == y == 3 else 0)) for x in range(8)) for y in range(8))
    raw = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 8, 8, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')
    return 'data:image/png;base64,' + base64.b64encode(raw).decode()

def verify(browser):
    with tempfile.TemporaryDirectory(prefix='okta-avatar-') as work:
        bundle = Path(work) / 'avatar.js'
        subprocess.run(['node', '--input-type=module', '-e', '''
            import {build} from 'esbuild';
            await build({stdin:{contents:`import React from 'react';
              import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
              import {Avatar} from './src/client/ui.jsx';
              const root=createRoot(document.getElementById('root'));
              window.renderAvatar=props=>flushSync(()=>root.render(React.createElement(Avatar,props)));`,
              resolveDir:process.cwd(),loader:'jsx'},outfile:process.argv[1],bundle:true,format:'iife',minify:true});
        ''', str(bundle)], cwd=ROOT, check=True)
        with browser.new_context(viewport={'width': 390, 'height': 844}) as context:
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.set_content('<div id="root"></div>')
            for name in ['style.css', 'board.css', 'avatar-editor.css', 'workspace.css']:
                page.add_style_tag(content=(ROOT / 'src/client' / name).read_text())
            page.add_script_tag(path=str(bundle))
            avatar = page.locator('.avatar')
            def render(src=''):
                page.evaluate('src=>renderAvatar({name:"Альфа Бета",src,className:"staff-contact-avatar"})', src)
            def geometry():
                return avatar.evaluate('el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return [r.width,r.height,s.backgroundColor,s.borderRadius,s.fontSize]}')
            def loaded(src):
                render(src)
                page.wait_for_function('document.querySelector(".avatar img")?.complete && document.querySelector(".avatar img").naturalWidth===8')
                expect(avatar).to_have_text('')
                assert geometry() == baseline
            render()
            expect(avatar).to_have_text('АБ')
            baseline = geometry()
            assert baseline[:2] == [160, 160]
            loaded(transparent_png(200))
            loaded(transparent_png(30))
            render('data:image/png;base64,YnJva2Vu')
            expect(avatar.locator('img')).to_have_count(0)
            expect(avatar).to_have_text('АБ')
            assert geometry() == baseline
            loaded(transparent_png(200))
            render()
            expect(avatar).to_have_text('АБ')
            assert geometry() == baseline
            assert not errors, errors
    print('Avatar: transparent PNG and replacements hide initials, absent/broken images restore them, geometry/background unchanged', flush=True)

if __name__ == '__main__':
    with sync_playwright() as pw:
        for engine in ['chromium', 'webkit']:
            options = {'executable_path': os.environ['CHROMIUM_PATH']} if engine == 'chromium' and os.getenv('CHROMIUM_PATH') else {}
            browser = getattr(pw, engine).launch(**options)
            try:
                verify(browser)
            finally:
                browser.close()
