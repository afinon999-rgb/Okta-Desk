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
        ('external-insets-cleared', 793, 852, 59, 34, 0, 0, 'media', 'iPhone'),
        ('reserved-status-band', 793, 852, 59, 34, 0, 16, 'media', 'iPhone'),
        ('full-viewport', 852, 852, 59, 34, 0, 16, 'media', 'iPhone'),
        ('short-fixed-and-apis', 852, 852, 59, 34, 59, 16, 'media', 'iPhone'),
        ('anomalous-safe-area', 852, 852, 59, 93, 59, 16, 'media', 'iPhone'),
        ('zero-top-window', 793, 852, 0, 34, 0, 16, 'media', 'iPhone'),
        ('ordinary-window', 750, 852, 59, 34, 0, 16, 'media', 'iPhone'),
        ('zero-bottom', 852, 852, 0, 0, 0, 0, 'media', 'iPhone'),
        ('system-21', 852, 852, 0, 21, 0, 16, 'media', 'iPhone'),
        ('navigator-standalone', 852, 852, 59, 34, 0, 16, 'navigator', 'iPhone'),
        ('navigator-reserved', 793, 852, 59, 34, 0, 16, 'navigator', 'iPhone'),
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
            })()'''.replace('STALE',str(stale)).replace('MEDIA','true' if mode == 'media' else 'false'))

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

            geometry(padding=16 if name=='external-insets-cleared' else expected)
            if name=='external-insets-cleared':
                # iOS may change its own reported insets; this is independent of
                # viewport meta and must keep the genuine zero gap at zero.
                page.evaluate("""()=>{
                    for(const side of ['top','bottom'])document.documentElement.style.setProperty('--test-safe-'+side,'0px');
                    dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('resize'));
                }""")
                safe_top=safe_bottom=0
                page.wait_for_function("!document.documentElement.hasAttribute('data-system-inset-reserved')")
                geometry()
            legacy=device=='iPhone' and safe_top>0 and screen_height-available==safe_top
            assert page.evaluate('testViewportWrites') == []
            assert page.evaluate("document.querySelector('meta[name=viewport]').content===testViewportOriginal")
            if device=='iPhone':
                assert page.evaluate("document.querySelector('.navigation-insets').getBoundingClientRect().height") == available
                header_padding=0 if legacy else safe_top
                assert page.locator('.board-header').evaluate('el=>parseFloat(getComputedStyle(el).paddingTop)')==header_padding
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
            assert page.evaluate('testViewportWrites')==[]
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
            # Returning from rotation and opening a dialog preserve cover.
            assert page.evaluate("document.querySelector('meta[name=viewport]').content===testViewportOriginal")
            assert page.evaluate('testViewportWrites')==[]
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
            assert page.evaluate("document.querySelector('meta[name=viewport]').content===testViewportOriginal")
            page.locator('.fest-home').get_by_role('button',name='Чат',exact=True).click()
            geometry(count=2)
            tap_label(1)
            geometry(count=2)
            page.get_by_role('complementary',name='Темы чата').get_by_role('button',name='Передача смены',exact=False).click()
            page.locator('.composer').wait_for()
            page.wait_for_function("document.querySelector('meta[name=viewport]').content===testViewportOriginal")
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
    # Font protection must work on public entry pages without touch-callout
    # feature emulation, including iPadOS desktop-style identification.
    for device in ['iPhone','iPad','MacIntel']:
        with browser.new_context(viewport={'width':844,'height':390},
                                 user_agent=f'Mozilla/5.0 ({device}) AppleWebKit/605.1.15 Safari/604.1',
                                 is_mobile=True,has_touch=True) as context:
            if device=='MacIntel':
                context.add_init_script("Object.defineProperty(navigator,'platform',{value:'MacIntel'});Object.defineProperty(navigator,'maxTouchPoints',{value:5})")
            page=context.new_page();page.goto(origin+'/register');field=page.locator('[name=email]');field.wait_for()
            for size,minimum in [('100%',16),('175%',28)]:
                page.evaluate('size=>document.documentElement.style.fontSize=size',size)
                assert field.evaluate('el=>parseFloat(getComputedStyle(el).fontSize)')>=minimum
            assert page.locator('.mobile-nav').count()==0
    print('Public Apple touch entry preserves 16px minimum and larger text before sign-in',flush=True)



def check_apple_dialog_textarea(browser, origin):
    """Keep the active draft inside a scrolling landscape dialog at both scales."""
    agent='Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
    for scale in [1,1.15]:
        with browser.new_context(viewport={'width':844,'height':390},user_agent=agent,
                                 is_mobile=True,has_touch=True,reduced_motion='reduce') as context:
            context.add_init_script('''(()=>{
                const supports=CSS.supports.bind(CSS);
                CSS.supports=(...args)=>args[0]==='-webkit-touch-callout'?true:supports(...args);
                Object.defineProperty(navigator,'standalone',{value:true});
                let model={height:390,width:844,scale:1,offsetTop:0,offsetLeft:0};
                for(const key of Object.keys(model))Object.defineProperty(visualViewport,key,{get:()=>model[key]});
                window.dialogViewport=next=>{Object.assign(model,next);visualViewport.dispatchEvent(new Event('resize'))};
            })()''')
            page=context.new_page();page.goto(origin+'/#support')
            page.get_by_role('button',name='Новое обращение').click()
            field=page.get_by_role('textbox',name='Что произошло?')
            short='Первая строка черновика';field.fill(short)
            page.wait_for_function("document.activeElement===document.querySelector('.dialog textarea') && visualViewport.scale===1 && !document.documentElement.hasAttribute('data-viewport-pan')",polling=50)
            baseline=field.evaluate('el=>el.getBoundingClientRect().height')
            def settled(left,clearance=7.5):
                try:
                    page.wait_for_function('''([scale,left,clearance])=>{
                    const field=document.querySelector('.dialog textarea'),panel=field.closest('.dialog'),shell=field.closest('.scrim');
                    const f=field.getBoundingClientRect(),p=panel.getBoundingClientRect(),s=shell.getBoundingClientRect();
                    const height=Math.floor(203/scale);
                    return document.activeElement===field && document.documentElement.hasAttribute('data-viewport-pan') &&
                        Math.abs(visualViewport.scale-scale)<.001 && Math.abs(s.left-left)<1 && Math.abs(s.top-113)<1 &&
                        Math.abs(s.height-height)<1 && f.height<=p.height-16+.5 &&
                        f.top>=p.top+clearance && f.bottom<=p.bottom-clearance && f.height>=44 && panel.scrollHeight>panel.clientHeight;
                    }''',arg=[scale,left,clearance],polling=50)
                except Exception:
                    print(page.locator('.dialog textarea').evaluate('el=>({field:el.getBoundingClientRect().toJSON(),panel:el.closest(".dialog").getBoundingClientRect().toJSON(),shell:el.closest(".scrim").getBoundingClientRect().toJSON(),value:el.value.length,scroll:el.scrollTop,pan:document.documentElement.hasAttribute("data-viewport-pan"),active:document.activeElement===el})'),flush=True)
                    raise
            for left in [0,844-844/scale]:
                page.evaluate('([scale,left])=>dialogViewport({scale,width:844/scale,height:203/scale,offsetTop:113,offsetLeft:left})',[scale,left])
                settled(left)
                assert field.input_value()==short
                assert field.evaluate('el=>el.scrollTop===0')
            # Enough actual keystrokes to overflow the input, without autofill or
            # platform-specific Ctrl shortcuts that can move focus on macOS.
            lines=[f'Строка {n} черновика' for n in range(1,13)]
            field.fill('');field.focus()
            page.wait_for_function("document.activeElement===document.querySelector('.dialog textarea')",polling=50)
            for index,line in enumerate(lines):
                field.press_sequentially(line)
                if index<len(lines)-1:field.press('Enter')
            field.press('End');field.press_sequentially(' конец')
            page.wait_for_function('''()=>{
                const el=document.querySelector('.dialog textarea'),padding=parseFloat(getComputedStyle(el).paddingBottom);
                return el.value.endsWith('конец') && el.selectionStart===el.value.length && el.scrollTop>0 &&
                    el.scrollHeight>el.clientHeight && el.scrollTop+el.clientHeight>=el.scrollHeight-padding-1;
            }''',polling=50)
            # Native caret reveal may shift the panel scroll by a few pixels.
            # The entire textarea still has to remain inside its visible panel.
            settled(844-844/scale,clearance=0)
            for _ in lines:field.press('ArrowUp')
            for _ in lines[0]:field.press('ArrowLeft')
            page.wait_for_function("document.querySelector('.dialog textarea').selectionStart===0",polling=50)
            field.press_sequentially('Начало. ')
            page.wait_for_function('''()=>{
                const el=document.querySelector('.dialog textarea'),padding=parseFloat(getComputedStyle(el).paddingTop);
                return el.value.startsWith('Начало. Строка 1') && el.value.endsWith('конец') && el.scrollTop<=padding+1;
            }''',polling=50)
            settled(844-844/scale,clearance=0)
            field.evaluate('el=>el.blur()')
            page.evaluate('dialogViewport({scale:1,width:844,height:390,offsetTop:0,offsetLeft:0})')
            page.wait_for_function('''baseline=>!document.documentElement.hasAttribute('data-viewport-pan') &&
                Math.abs(document.querySelector('.dialog textarea').getBoundingClientRect().height-baseline)<1''',arg=baseline,polling=50)
    print('Apple landscape dialog: short and typed long draft stay inside both scales, resting rows restored',flush=True)


def check_iphone_focus_viewport(browser, origin):
    """Real forms with synthetic VisualViewport reports, including omitted events."""
    check_apple_dialog_textarea(browser,origin)
    agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
    for installed in [False,True]:
        with browser.new_context(viewport={'width':393,'height':852},user_agent=agent,
                                 is_mobile=True,has_touch=True,reduced_motion='reduce') as context:
            context.add_init_script('''(()=>{
                const media=matchMedia.bind(window),supports=CSS.supports.bind(CSS);
                CSS.supports=(...args)=>args[0]==='-webkit-touch-callout'?true:supports(...args);
                window.matchMedia=q=>q==='(display-mode:standalone)'?{matches:INSTALLED}:media(q);
                Object.defineProperty(navigator,'standalone',{value:INSTALLED,configurable:true});
                let model={height:852,width:393,offsetTop:0,offsetLeft:0,scale:1};
                window.focusViewportReads=[];
                for(const key of Object.keys(model))Object.defineProperty(visualViewport,key,{get:()=>{if(key==='height')focusViewportReads.push([performance.now(),model.height]);return model[key]},configurable:true});
                window.focusViewport=(next,notify=true)=>{
                    Object.assign(model,next);if(notify)visualViewport.dispatchEvent(new Event('resize'));
                };
            })()'''.replace('INSTALLED','true' if installed else 'false'))
            page=context.new_page();errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
            page.goto(origin+'/#support');page.get_by_role('button',name='Новое обращение').click()
            dialog=page.get_by_role('dialog',name='Сообщить о проблеме')
            field=dialog.get_by_role('textbox',name='Что произошло?')
            original=page.locator('meta[name=viewport]').get_attribute('content')
            for size in [{'width':393,'height':852},{'width':844,'height':390}]:
                page.set_viewport_size(size)
                for text_size in ['100%','175%']:
                    page.evaluate('size=>document.documentElement.style.fontSize=size',text_size)
                    assert field.evaluate('el=>parseFloat(getComputedStyle(el).fontSize)') >= (28 if text_size=='175%' else 16), [size,text_size,field.evaluate('el=>getComputedStyle(el).fontSize')]
            page.evaluate("document.documentElement.style.removeProperty('font-size')")
            page.set_viewport_size({'width':393,'height':852})
            field.fill('Синтетический черновик')
            # Focus zoom may arrive well before any keyboard height is lost.
            for left in [0,78.6]:
                page.evaluate('left=>focusViewport({scale:1.25,width:314.4,height:681.6,offsetLeft:left})',left)
                page.wait_for_function('''left=>{
                    const r=document.querySelector(".scrim").getBoundingClientRect();
                    return Math.abs(r.left-left)<1 && Math.abs(r.width-314.4)<1;
                }''',arg=left)
                for control in [field,dialog.get_by_role('button',name='Закрыть',exact=True)]:
                    assert control.evaluate('''(el,left)=>{
                        const r=el.getBoundingClientRect();return r.left>=left-1 && r.right<=left+315.5;
                    }''',left)
                assert field.evaluate('el=>document.activeElement===el')
                assert field.input_value()=='Синтетический черновик'
            page.evaluate("focusViewport({scale:1,width:393,height:440,offsetLeft:0,offsetTop:340})")
            page.wait_for_function("getComputedStyle(document.documentElement).getPropertyValue('--visible-top')==='340px'")
            page.wait_for_timeout(3200) # Exhaust the original focus budget while the keyboard stays open.
            field.evaluate('el=>el.blur()')
            page.evaluate("focusViewport({scale:1.25,width:314.4,height:352,offsetLeft:72})")
            page.wait_for_function("document.documentElement.hasAttribute('data-viewport-focus-zoom')",polling=50)
            for left in [72,0]:
                page.evaluate('left=>focusViewport({offsetLeft:left})',left)
                page.wait_for_function('left=>Math.abs(document.querySelector(".scrim").getBoundingClientRect().left-left)<1',arg=left)
                assert dialog.evaluate('el=>el.getBoundingClientRect().width') <= 315
                assert field.input_value()=='Синтетический черновик'
                assert page.locator('.board-actions .account-button').evaluate('''(el,left)=>{
                    const r=el.getBoundingClientRect();return r.width>=44 && r.height>=44 && r.left>=left && r.right<=left+315;
                }''',left)
                assert page.locator('.board-identity .brand-format').evaluate('(el,left)=>{const r=el.getBoundingClientRect();return r.left>=left && r.right<=left+315}',left)
            page.evaluate("setTimeout(()=>focusViewport({height:681.6,offsetTop:0},false),650)")
            try:
                page.wait_for_function("!document.documentElement.hasAttribute('data-viewport-pan') && !document.documentElement.hasAttribute('data-chat-keyboard')",timeout=3000,polling=50)
            except Exception:
                print(page.evaluate("({installed:"+str(installed).lower()+",reads:focusViewportReads,now:performance.now(),attrs:document.documentElement.outerHTML.slice(0,800)})"),flush=True)
                raise
            assert page.locator('.scrim').evaluate('el=>Math.abs(el.getBoundingClientRect().top)<1')
            assert dialog.evaluate('el=>el.getBoundingClientRect().right') <= 315.5
            # Refocusing at scale 1.25 must rearm when WebKit releases zoom
            # while that same field is still editing with the keyboard open.
            field.focus()
            page.evaluate("focusViewport({scale:1,width:393,height:440,offsetLeft:0,offsetTop:340})")
            page.wait_for_function("document.documentElement.hasAttribute('data-viewport-pan') && !document.documentElement.hasAttribute('data-viewport-focus-zoom')",polling=50)
            page.evaluate("focusViewport({scale:1.25,width:314.4,height:352,offsetLeft:72})")
            page.wait_for_function("document.documentElement.hasAttribute('data-viewport-focus-zoom')",polling=50)
            field.evaluate('el=>el.blur()')
            page.evaluate("focusViewport({height:681.6,offsetTop:0})")
            page.wait_for_function("!document.documentElement.hasAttribute('data-viewport-pan')",polling=50)
            assert page.locator('.scrim').evaluate('el=>{const r=el.getBoundingClientRect();return Math.abs(r.left-72)<1 && r.width<=315}')
            # Real close action and a removed focused field must release stale geometry.
            page.evaluate("focusViewport({scale:1,width:393,height:852,offsetLeft:0})")
            dialog.get_by_role('button',name='Закрыть',exact=True).click()
            page.get_by_role('navigation',name='Нижнее меню').wait_for()
            page.goto(origin+'/#topics?view=direct')
            page.get_by_role("button", name="Действия чата", exact=True).click()
            page.get_by_role('button',name='Новая группа',exact=True).click()
            group=page.get_by_role('dialog',name='Новая группа',exact=True)
            group.get_by_role('textbox',name='Название группы').fill('Проверка')
            page.evaluate("focusViewport({height:440,offsetTop:340})")
            page.wait_for_timeout(3200)
            group.get_by_role('button',name='Закрыть',exact=True).click()
            page.evaluate("setTimeout(()=>focusViewport({height:852,offsetTop:0},false),650)")
            page.wait_for_function("visualViewport.height===852 && visualViewport.offsetTop===0 && "
                                   "!document.documentElement.hasAttribute('data-viewport-pan') && !document.documentElement.hasAttribute('data-chat-keyboard')",timeout=3000,polling=50)
            assert page.locator('.app-shell').evaluate('el=>Math.abs(el.getBoundingClientRect().top)<1 && Math.abs(el.getBoundingClientRect().height-852)<1')
            page.goto(origin+'/#topics')
            page.locator('.chat-list-row').filter(has_text='Передача смены').first.click()
            composer=page.locator('.composer textarea')
            composer.fill('Проверка границ')
            send=page.get_by_role('button',name='Отправить сообщение',exact=True)
            # Width before scale, then a stale width with a valid X offset.
            for scale,width,left in [(1,314.4,0),(1.25,393,72)]:
                page.evaluate('p=>focusViewport(p)',dict(scale=scale,width=width,height=435,offsetTop=230,offsetLeft=left))
                page.wait_for_function('''left=>{
                    const r=document.querySelector(".app-shell").getBoundingClientRect();
                    return Math.abs(r.left-left)<1 && Math.abs(r.width-314.4)<1;
                }''',arg=left)
                for control in [composer,send]:
                    assert control.evaluate('''(el,left)=>{
                        const r=el.getBoundingClientRect();
                        return r.left>=left-1 && r.right<=left+315.5 && r.top>=229 && r.bottom<=666;
                    }''',left)
                assert composer.input_value()=='Проверка границ'
            page.evaluate("focusViewport({scale:1,width:393,height:341,offsetTop:511,offsetLeft:0})")
            page.wait_for_function("document.documentElement.style.getPropertyValue('--visible-top')==='511px'")
            page.get_by_role('button',name='Список тем',exact=True).click()
            page.locator('.chat-search-row input').wait_for()
            page.evaluate("focusViewport({height:341,offsetTop:511})")
            page.wait_for_function('''()=>{
                const r=document.querySelector(".app-shell").getBoundingClientRect();
                return Math.abs(r.top)<1 && Math.abs(r.height-852)<1;
            }''',timeout=3000)
            page.get_by_role('navigation',name='Нижнее меню').wait_for()
            page.evaluate("focusViewport({height:852,offsetTop:0})")
            search=page.locator('.chat-search-row input');search.fill('')
            page.evaluate("focusViewport({height:440,offsetTop:340})")
            page.evaluate("focusViewport({scale:1.25,width:314.4,height:352,offsetLeft:72})")
            page.wait_for_function("document.documentElement.hasAttribute('data-viewport-focus-zoom')",polling=50)
            search.evaluate('el=>el.blur()')
            page.evaluate("focusViewport({height:681.6,offsetTop:0})")
            page.wait_for_function("!document.documentElement.hasAttribute('data-viewport-pan')",polling=50)
            assert search.evaluate('el=>el.matches(":placeholder-shown") && getComputedStyle(el).textOverflow==="ellipsis"')
            page.get_by_role("button", name="Действия чата", exact=True).click()
            page.get_by_role('button',name='Фильтры тем',exact=True).click()
            page.get_by_role('combobox',name='Раздел чата, Все разделы',exact=True).click()
            choice=page.locator('.choice-dialog[open]');choice.wait_for()
            assert choice.evaluate('el=>{const r=el.getBoundingClientRect();return r.left>=71 && r.right<=387.5 && r.top>=0 && r.bottom<=682.5}'), choice.evaluate("el=>({rect:el.getBoundingClientRect().toJSON(),css:getComputedStyle(el).cssText,inset:[getComputedStyle(el).top,getComputedStyle(el).right,getComputedStyle(el).bottom,getComputedStyle(el).left],attrs:document.documentElement.outerHTML.slice(0,800)})")
            choice.get_by_role('button',name='Закрыть список',exact=True).click()
            # Native pinch before focus keeps normal width after dismissal.
            page.evaluate("focusViewport({scale:1,width:393,height:852,offsetLeft:0})")
            page.wait_for_function("!document.documentElement.hasAttribute('data-viewport-focus-zoom')")
            page.evaluate("focusViewport({scale:1.25,width:314.4,height:681.6,offsetLeft:72})")
            page.evaluate('()=>new Promise(requestAnimationFrame)')
            assert not page.locator('html').evaluate("el=>el.hasAttribute('data-viewport-focus-zoom')")
            assert search.evaluate('el=>getComputedStyle(el).textOverflow!=="ellipsis"')
            page.evaluate("focusViewport({scale:1,width:320,height:852,offsetLeft:0})")
            page.set_viewport_size({'width':320,'height':852})
            search.focus();page.evaluate("focusViewport({height:440,offsetTop:340})")
            page.evaluate("focusViewport({scale:1.15,width:320/1.15,height:440/1.15,offsetLeft:0})")
            page.wait_for_function("document.documentElement.hasAttribute('data-viewport-focus-narrow') && Math.abs(document.querySelector('.app-shell').getBoundingClientRect().width-320/1.15)<1",polling=50)
            search.evaluate('el=>el.blur()')
            page.evaluate("focusViewport({height:852/1.15,offsetTop:0})")
            page.wait_for_function("!document.documentElement.hasAttribute('data-chat-keyboard') && !document.documentElement.hasAttribute('data-viewport-pan')",polling=50)
            assert page.locator('.board-actions .account-button').evaluate('el=>{const r=el.getBoundingClientRect();return r.width>=44 && r.height>=44 && r.left>=0 && r.right<=320/1.15+1}')
            assert page.locator('.board-identity .brand-format').evaluate('el=>{const r=el.getBoundingClientRect();return r.left>=0 && r.right<=320/1.15+1}')
            assert search.evaluate('el=>{const r=el.getBoundingClientRect();return r.left>=0 && r.right<=320/1.15+1}'), search.evaluate('el=>({rect:el.getBoundingClientRect().toJSON(),parent:el.parentElement.getBoundingClientRect().toJSON(),shell:document.querySelector(".app-shell").getBoundingClientRect().toJSON(),attrs:document.documentElement.outerHTML.slice(0,600)})')
            assert search.evaluate('el=>el.matches(":placeholder-shown") && getComputedStyle(el).textOverflow==="ellipsis"')
            search.fill('Проверка')
            assert search.evaluate('el=>!el.matches(":placeholder-shown") && getComputedStyle(el).textOverflow!=="ellipsis"')
            assert page.locator('meta[name=viewport]').get_attribute('content')==original
            assert not errors,errors
            print(f'iPhone {"PWA" if installed else "Safari"}: real report/group, fonts, both zoom axes and omitted resize recovery passed',flush=True)


def main():
    with shared['staff_preview']() as origin,shared['staff_preview'](as_owner=False) as guest,sync_playwright() as pw:
        browser=pw.webkit.launch(executable_path=os.getenv('WEBKIT_PATH'))
        try:
            check_iphone_focus_viewport(browser,origin)
            check_bottom_navigation(browser,origin)
            check_native_navigation(browser,origin)
            check_guest_without_navigation(browser,guest)
        finally:browser.close()


if __name__=='__main__':main()
