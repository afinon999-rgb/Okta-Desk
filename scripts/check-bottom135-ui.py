"""Synthetic legacy installed-Apple viewport models; not real-device evidence."""
import os
from pathlib import Path
import runpy
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
shared = runpy.run_path(str(ROOT / 'scripts/check-workspace-ui.py'))


def check_bottom_navigation(browser, origin):
    # Accessible CSS viewport can differ from the physical screen. Never extend
    # the shell to screen/large-viewport height to make a geometric check pass.
    cases = [
        ('auto-cleared-status-band', 793, 852, 59, 34, 0, 16, 'media', 'iPhone'),
        ('reserved-status-band', 793, 852, 59, 34, 0, 0, 'media', 'iPhone'),
        ('full-viewport', 852, 852, 59, 34, 0, 16, 'media', 'iPhone'),
        ('short-fixed-and-apis', 852, 852, 59, 34, 59, 16, 'media', 'iPhone'),
        ('anomalous-safe-area', 852, 852, 59, 93, 59, 16, 'media', 'iPhone'),
        ('zero-top-window', 793, 852, 0, 34, 0, 16, 'media', 'iPhone'),
        ('ordinary-window', 750, 852, 59, 34, 0, 16, 'media', 'iPhone'),
        ('zero-bottom', 852, 852, 0, 0, 0, 0, 'media', 'iPhone'),
        ('system-21', 852, 852, 0, 21, 0, 16, 'media', 'iPhone'),
        ('navigator-standalone', 852, 852, 59, 34, 0, 16, 'navigator', 'iPhone'),
        ('navigator-reserved', 793, 852, 59, 34, 0, 0, 'navigator', 'iPhone'),
        ('ipad-narrow-window', 852, 852, 59, 34, 0, 34, 'media', 'iPad'),
    ]
    for name, available, screen_height, safe_top, safe_bottom, stale, expected, mode, device in cases:
        agent = (f'Mozilla/5.0 ({device}; CPU {"iPhone " if device == "iPhone" else ""}OS 18_0 like Mac OS X) '
                 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
        with browser.new_context(viewport={'width':393,'height':available},
                                 screen={'width':393,'height':screen_height}, user_agent=agent,
                                 is_mobile=True,has_touch=True) as context:
            context.add_init_script('''(() => {
                document.addEventListener('DOMContentLoaded',()=>{
                    const meta=document.querySelector('meta[name=viewport]');
                    window.testViewportOriginal=meta.content;window.testViewportWrites=[];
                    new MutationObserver(()=>{
                        window.testViewportWrites.push(meta.content);
                        if(REACT){
                            const auto=meta.content.includes('viewport-fit=auto');
                            for(const side of ['top','bottom']){
                                if(auto)document.documentElement.style.setProperty('--test-safe-'+side,'0px');
                                else document.documentElement.style.removeProperty('--test-safe-'+side);
                            }
                            dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('resize'));
                        }
                    }).observe(meta,{attributes:true,attributeFilter:['content']});
                });
                const matchMedia = window.matchMedia.bind(window);
                window.matchMedia = query => query === '(display-mode:standalone)' ?
                    {matches:MEDIA} : matchMedia(query);
                Object.defineProperty(navigator,'standalone',{configurable:true,value:true});
                const supports = CSS.supports.bind(CSS);
                CSS.supports = (...args) => args[0] === '-webkit-touch-callout' ? true : supports(...args);
                const innerDescriptor = Object.getOwnPropertyDescriptor(window,'innerHeight');
                const nativeHeight = () => innerDescriptor.get.call(window);
                const clientDescriptor = Object.getOwnPropertyDescriptor(Element.prototype,'clientHeight');
                const stale = STALE;
                Object.defineProperty(window, 'innerHeight', {configurable:true,get:()=>nativeHeight()-stale});
                Object.defineProperty(Element.prototype,'clientHeight',{configurable:true,get(){
                    return this===document.documentElement ? nativeHeight()-stale : clientDescriptor.get.call(this);
                }});
                let cover = stale, top = 0, scale = 1;
                for (const [key,get] of Object.entries({height:()=>nativeHeight()-cover,offsetTop:()=>top,scale:()=>scale}))
                    Object.defineProperty(visualViewport,key,{configurable:true,get});
                window.restoreBottomReports = () => {
                    Object.defineProperty(window,'innerHeight',innerDescriptor);
                    Object.defineProperty(Element.prototype,'clientHeight',clientDescriptor);
                    for(const k of ['height','offsetTop','scale'])delete visualViewport[k];
                    window.dispatchEvent(new Event('orientationchange'));
                };
                window.setBottomModel = (next, pan=0, zoom=1) => {
                    cover=next;top=pan;scale=zoom;
                    visualViewport.dispatchEvent(new Event('resize'));
                };
            })()'''.replace('STALE',str(stale)).replace('MEDIA','true' if mode == 'media' else 'false').replace('REACT','true' if name == 'auto-cleared-status-band' else 'false'))

            def model(route):
                response=route.fetch()
                css=(response.text().replace('env(safe-area-inset-top,0px)',f'var(--test-safe-top,{safe_top}px)')
                     .replace('env(safe-area-inset-bottom,0px)',f'var(--test-safe-bottom,{safe_bottom}px)')
                     .replace('(display-mode:standalone)','(min-width:0px)' if mode == 'media' else '(max-width:0px)')
                     .replace('(display-mode:browser)','(max-width:0px)')
                     .replace('(-webkit-touch-callout:none)','(display:grid)'))
                if stale:
                    # A transformed shortened root makes inset:0;height:auto
                    # genuinely end early, independently of mocked API reports.
                    css+=f' html{{transform:translateZ(0);height:calc(100dvh - {stale}px)}}'
                route.fulfill(response=response,body=css)
            context.route('**/*.css',model)
            page=context.new_page()
            errors=[]
            page.on('pageerror',lambda error: errors.append(str(error)))
            page.goto(origin+'/#overview')
            nav=page.get_by_role('navigation',name='Нижнее меню')
            nav.wait_for()
            assert not errors, errors
            assert page.locator('html').get_attribute('data-installed-iphone') == ('' if device == 'iPhone' else None)
            assert page.evaluate('[innerHeight,document.documentElement.clientHeight,visualViewport.height]') == [available-stale]*3

            def geometry(height=available,padding=expected,count=5,label_inset=None):
                if label_inset is None:
                    label_inset=padding+(1 if device == 'iPad' else 0)
                page.locator('.main-content').evaluate('''async main=>{
                    await Promise.all(main.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity)
                        .map(a=>a.finished.catch(()=>{})));
                }''')
                try:
                    page.wait_for_function('''([height,padding,count,labelInset])=>{
                        const nav=document.querySelector('.mobile-nav'),r=nav.getBoundingClientRect();
                        const buttons=[...nav.querySelectorAll('button')];
                        const content=document.querySelector('.main-content').getBoundingClientRect();
                        return Math.abs(r.bottom-height)<1 && Math.abs(content.bottom-r.top)<1 &&
                            buttons.length===count && buttons.every(b=>{
                                const q=b.getBoundingClientRect(),label=b.lastElementChild.getBoundingClientRect();
                                const text=document.createRange();text.selectNodeContents(b.lastElementChild);
                                const glyphs=[...text.getClientRects()];
                                return q.width>=44 && q.height>=44 && Math.abs(r.bottom-q.bottom-padding)<1 &&
                                  glyphs.length>0 && glyphs.every(g=>g.left>=q.left-1 && g.right<=q.right+1 && g.top>=q.top-1 && g.bottom<=q.bottom+1) &&
                                  label.bottom<=q.bottom+1 && (labelInset<0 || Math.abs(r.bottom-label.bottom-labelInset)<1) &&
                                  b.scrollWidth<=b.clientWidth+1 && label.left>=q.left-1 && label.right<=q.right+1 &&
                                  b.contains(document.elementFromPoint(label.x+label.width/2,label.y+label.height/2)) &&
                                  b.contains(document.elementFromPoint(label.x+label.width/2,label.bottom-.5));
                            });
                    }''',arg=[height,padding,count,label_inset],timeout=3000)
                except Exception:
                    print(name, page.locator('.mobile-nav button').evaluate_all("""buttons=>buttons.map(b=>{
                        const range=document.createRange();range.selectNodeContents(b.lastElementChild);
                        return {button:b.getBoundingClientRect().toJSON(),label:b.lastElementChild.getBoundingClientRect().toJSON(),
                            glyphs:[...range.getClientRects()].map(r=>r.toJSON()),scroll:[b.scrollWidth,b.clientWidth],
                            styles:[getComputedStyle(b).fontSize,getComputedStyle(b).whiteSpace,getComputedStyle(b).overflowWrap]};
                    })"""),flush=True)
                    raise
            def tap_label(index):
                label=nav.locator('button').nth(index).locator('span').last.bounding_box()
                page.touchscreen.tap(label['x']+label['width']/2,label['y']+label['height']-.5)

            geometry()
            legacy=device=='iPhone' and safe_top>0 and screen_height-available==safe_top
            if legacy:
                page.wait_for_function("document.querySelector('meta[name=viewport]').content.includes('viewport-fit=auto')")
                assert page.evaluate('testViewportWrites') == [page.evaluate("testViewportOriginal.replace('viewport-fit=cover','viewport-fit=auto')")]
                assert page.evaluate("document.querySelector('.navigation-insets').getBoundingClientRect().height") == available
            else:
                assert page.evaluate('testViewportWrites') == []
            for text_scale in ([1,1.75] if name in ('full-viewport','zero-bottom') else [1]):
                if text_scale != 1:
                    nav.locator('button').evaluate_all("""buttons=>buttons.forEach(b=>{
                        b.style.fontSize=parseFloat(getComputedStyle(b).fontSize)*1.75+'px';
                    })""")
                    geometry()
                for i in [1,2,3,4,0]:
                    tap_label(i)
                    page.wait_for_function('i=>document.querySelectorAll(".mobile-nav button")[i].getAttribute("aria-current")==="page"',arg=i)
                    geometry()
            nav.locator('button').evaluate_all("buttons=>buttons.forEach(b=>b.style.removeProperty('font-size'))")
            # Focus changes, keyboard pan, pinch, dismissal without navigation,
            # background return and rotation all re-read the available edge.
            page.evaluate('''()=>{const t=document.createElement('textarea');t.id='bottom-draft';
                t.value='Черновик';t.style.cssText='position:fixed;top:100px;left:100px';
                document.body.append(t);t.focus();setBottomModel(420,20);}''')
            geometry(available-400,max(2,safe_bottom) if mode == 'navigator' else 2,label_inset=-1 if mode == 'navigator' else 3)
            page.evaluate('''()=>{setBottomModel(420,35);document.getElementById('bottom-draft').blur()}''')
            geometry(available-385,max(2,safe_bottom) if mode == 'navigator' else 2,label_inset=-1 if mode == 'navigator' else 3)
            page.evaluate('''stale=>{setBottomModel(stale);window.dispatchEvent(new Event('pageshow'));
                document.dispatchEvent(new Event('visibilitychange'));}''',stale)
            geometry()
            if legacy:
                assert len(page.evaluate('testViewportWrites'))==1
            assert page.locator('#bottom-draft').input_value()=='Черновик'
            page.locator('#bottom-draft').evaluate('el=>el.remove()')
            page.evaluate('stale=>setBottomModel((innerHeight+stale)*(1-1/1.25),0,1.25)',stale)
            page.evaluate('stale=>setBottomModel(stale)',stale)
            geometry()
            # Playwright resets screen when resizing the viewport. Model physical
            # rotation separately, then restore both dimensions and native API reports.
            def physical_screen(width, height):
                page.evaluate("""([width,height])=>{
                    Object.defineProperty(screen,'width',{configurable:true,value:width});
                    Object.defineProperty(screen,'height',{configurable:true,value:height});
                    window.dispatchEvent(new Event('orientationchange'));
                }""", [width,height])
            page.set_viewport_size({'width':852,'height':393})
            page.evaluate('window.restoreBottomReports()')
            physical_screen(screen_height,393)
            geometry(393,max(2,min(44,safe_bottom)) if mode == 'media' else max(2,safe_bottom),
                     label_inset=max(2,min(44,safe_bottom))+1 if mode == 'media' else -1)
            page.set_viewport_size({'width':393,'height':available})
            physical_screen(393,screen_height)
            geometry()
            # Geometry may match before the post-rotation policy settles. A
            # covering dialog intentionally defers a not-yet-active auto policy.
            # Wait on the policy while its surface is still visible, then verify
            # that opening the dialog preserves it without another metadata write.
            page.wait_for_function("expected=>document.querySelector('meta[name=viewport]').content===(expected?testViewportOriginal.replace('viewport-fit=cover','viewport-fit=auto'):testViewportOriginal)",arg=legacy)
            if legacy:
                page.wait_for_function("document.documentElement.hasAttribute('data-iphone-nav-auto-fit')")
            settled_meta=page.locator('meta[name=viewport]').get_attribute('content')
            settled_writes=len(page.evaluate('testViewportWrites'))
            # Fest has two targets in the same grid, with actual navigation taps.
            page.get_by_role('button',name='Сменить формат · Окта-Брю').click()
            dialog=page.get_by_role('dialog')
            dialog.wait_for()
            assert page.locator('meta[name=viewport]').get_attribute('content')==settled_meta
            assert len(page.evaluate('testViewportWrites'))==settled_writes
            dialog.locator('.format-option.fest').click()
            dialog.get_by_role('button',name='Открыть формат').click()
            page.locator('.fest-home').wait_for()
            assert page.evaluate("expected=>document.querySelector('meta[name=viewport]').content===(expected?testViewportOriginal.replace('viewport-fit=cover','viewport-fit=auto'):testViewportOriginal)",legacy)
            page.locator('.fest-home').get_by_role('button',name='Чат',exact=True).click()
            geometry(count=2)
            tap_label(1)
            geometry(count=2)
            page.get_by_role('complementary',name='Темы чата').get_by_role('button',name='Общий чат двух форматов',exact=False).click()
            page.locator('.composer').wait_for()
            page.wait_for_function("expected=>document.querySelector('meta[name=viewport]').content===(expected?testViewportOriginal.replace('viewport-fit=cover','viewport-fit=auto'):testViewportOriginal)",arg=legacy)
            assert page.locator('.navigation-insets').count()==(1 if device == 'iPhone' else 0)
            assert page.locator('.composer').evaluate('el=>parseFloat(getComputedStyle(el).paddingBottom)') == (max(8,safe_bottom) if device == 'iPad' else max(2,expected))
            page.get_by_role('button',name='Список тем',exact=True).click()
            geometry(count=2)
            tap_label(0)
            page.locator('.fest-home').wait_for()
            page.get_by_role('button',name='Сменить формат · Окта-Фест').click()
            dialog=page.get_by_role('dialog');dialog.locator('.format-option.brew').click()
            dialog.get_by_role('button',name='Открыть формат').click()
            page.locator('.page-overview').wait_for()
            geometry()
            assert not errors, errors
            print(f'WebKit {name}: available={available}, screen={screen_height}, safe={safe_bottom}, labelGap={expected+(1 if device == 'iPad' else 0)}; taps, keyboard and recovery passed',flush=True)


def check_native_navigation(browser,origin):
    cases=[
        ('native18-reserved-zero',393,780,393,852,18,0,48,False),
        ('native18-reserved-inset',393,780,393,852,18,48,48,True),
        ('native18-real-system-inset',393,852,393,852,18,48,94,False),
        ('browser-system-inset',393,780,393,852,0,48,94,False),
        ('native17-system-inset',393,780,393,852,17,48,94,False),
        ('native18-landscape',852,393,852,465,18,48,94,False),
        ('native18-window',393,780,430,852,18,48,94,False),
        ('fold-existing-zero',673,841,673,913,18,0,48,False),
    ]
    for name,width,height,screen_width,screen_height,code,inset,row,duplicate in cases:
        agent=shared['ANDROID_AGENT']+(f' OktaDesk/{code} OktaDeskMobile' if code else '')
        with browser.new_context(viewport={'width':width,'height':height},
                                 screen={'width':screen_width,'height':screen_height},
                                 user_agent=agent,is_mobile=True,has_touch=True) as context:
            def model(route):
                response=route.fetch()
                css=(response.text().replace('env(safe-area-inset-top,0px)','24px')
                     .replace('env(safe-area-inset-bottom,0px)',f'{inset}px'))
                route.fulfill(response=response,body=css)
            context.route('**/*.css',model)
            page=context.new_page();page.goto(origin+'/#overview')
            nav=page.get_by_role('navigation',name='Нижнее меню');nav.wait_for()
            page.wait_for_function("""([height,row,duplicate])=>{
                const nav=document.querySelector('.mobile-nav'),r=nav.getBoundingClientRect();
                return document.documentElement.hasAttribute('data-nav-native-inset-reserved')===duplicate &&
                    Math.abs(r.bottom-height)<1 && Math.abs(r.height-row)<1 &&
                    [...nav.querySelectorAll('button')].every(b=>{
                        const q=b.getBoundingClientRect(),label=b.lastElementChild.getBoundingClientRect();
                        return Math.abs(q.height-44)<1 && q.width>=44 && label.left>=q.left-1 && label.right<=q.right+1 &&
                            b.contains(document.elementFromPoint(label.left+label.width/2,label.bottom-.5));
                    });
            }""",arg=[height,row,duplicate])
            original=page.locator('meta[name=viewport]').get_attribute('content')
            for i in [1,2,3,4,0]:
                label=nav.locator('button').nth(i).locator('span').last.bounding_box()
                page.touchscreen.tap(label['x']+label['width']/2,label['y']+label['height']-.5)
                page.wait_for_function('i=>document.querySelectorAll(".mobile-nav button")[i].getAttribute("aria-current")==="page"',arg=i)
            assert page.locator('meta[name=viewport]').get_attribute('content')==original
            print(f'{name}: row={row}, targets=44, duplicate={duplicate}; lower caption taps passed',flush=True)


def check_guest_without_navigation(browser,origin):
    with browser.new_context(viewport={'width':393,'height':793},screen={'width':393,'height':852},
                             user_agent='Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
                             is_mobile=True,has_touch=True) as context:
        context.add_init_script("""(()=>{
            const media=matchMedia.bind(window),supports=CSS.supports.bind(CSS);
            window.matchMedia=q=>q==='(display-mode:standalone)'?{matches:true}:media(q);
            CSS.supports=(...args)=>args[0]==='-webkit-touch-callout'?true:supports(...args);
        })()""")
        page=context.new_page();page.goto(origin+'/register');page.locator('[name=email]').wait_for()
        assert page.locator('.mobile-nav').count()==0
        assert page.locator('.navigation-insets').count()==0
        assert 'viewport-fit=cover' in page.locator('meta[name=viewport]').get_attribute('content')
        print('Unauthenticated iPhone without navigation: original viewport policy retained',flush=True)


def main():
    with shared['staff_preview']() as origin,shared['staff_preview'](as_owner=False) as guest,sync_playwright() as pw:
        browser=pw.webkit.launch(executable_path=os.getenv('WEBKIT_PATH'))
        try:
            check_bottom_navigation(browser,origin)
            check_native_navigation(browser,origin)
            check_guest_without_navigation(browser,guest)
        finally:browser.close()


if __name__=='__main__':main()
