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
        ('reserved-status-band', 793, 852, 59, 34, 0, 2),
        ('full-viewport', 852, 852, 59, 34, 0, 34),
        ('short-fixed-and-apis', 852, 852, 59, 34, 59, 34),
        ('anomalous-safe-area', 852, 852, 59, 93, 59, 44),
        ('zero-top-window', 793, 852, 0, 34, 0, 34),
        ('ordinary-window', 750, 852, 59, 34, 0, 34),
    ]
    for name, available, screen_height, safe_top, safe_bottom, stale, expected in cases:
        with browser.new_context(viewport={'width':393,'height':available},
                                 screen={'width':393,'height':screen_height},
                                 is_mobile=True,has_touch=True) as context:
            context.add_init_script('''(() => {
                const matchMedia = window.matchMedia.bind(window);
                window.matchMedia = query => query === '(display-mode:standalone)' ?
                    {matches:true} : matchMedia(query);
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
            })()'''.replace('STALE',str(stale)))

            def model(route):
                response=route.fetch()
                css=(response.text().replace('env(safe-area-inset-top,0px)',f'{safe_top}px')
                     .replace('env(safe-area-inset-bottom,0px)',f'{safe_bottom}px')
                     .replace('(display-mode:standalone)','(min-width:0px)')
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
            assert page.evaluate('[innerHeight,document.documentElement.clientHeight,visualViewport.height]') == [available-stale]*3

            def geometry(height=available,padding=expected,count=5):
                page.locator('.main-content').evaluate('''async main=>{
                    await Promise.all(main.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity)
                        .map(a=>a.finished.catch(()=>{})));
                }''')
                page.wait_for_function('''([height,padding,count])=>{
                    const nav=document.querySelector('.mobile-nav'),r=nav.getBoundingClientRect();
                    const buttons=[...nav.querySelectorAll('button')];
                    const content=document.querySelector('.main-content').getBoundingClientRect();
                    return Math.abs(r.bottom-height)<1 && Math.abs(content.bottom-r.top)<1 &&
                        buttons.length===count && buttons.every(b=>{
                            const q=b.getBoundingClientRect(),label=b.lastElementChild.getBoundingClientRect();
                            return q.width>=44 && q.height>=44 && Math.abs(r.bottom-q.bottom-padding)<1 &&
                              label.bottom<=q.bottom+1 && label.left>=q.left-1 && label.right<=q.right+1 &&
                              b.contains(document.elementFromPoint(label.x+label.width/2,label.y+label.height/2));
                        });
                }''',arg=[height,padding,count],timeout=3000)
            geometry()
            for i in [1,2,3,4,0]:
                nav.locator('button').nth(i).locator('span').last.click()
                page.wait_for_function('i=>document.querySelectorAll(".mobile-nav button")[i].getAttribute("aria-current")==="page"',arg=i)
                geometry()
            # Focus changes, keyboard pan, pinch, dismissal without navigation,
            # background return and rotation all re-read the available edge.
            page.evaluate('''()=>{const t=document.createElement('textarea');t.id='bottom-draft';
                t.value='Черновик';t.style.cssText='position:fixed;top:100px;left:100px';
                document.body.append(t);t.focus();setBottomModel(420,20);}''')
            geometry(available-400,2)
            page.evaluate('''()=>{setBottomModel(420,35);document.getElementById('bottom-draft').blur()}''')
            geometry(available-385,2)
            page.evaluate('''stale=>{setBottomModel(stale);window.dispatchEvent(new Event('pageshow'));
                document.dispatchEvent(new Event('visibilitychange'));}''',stale)
            geometry()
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
            geometry(393,min(44,safe_bottom))
            page.set_viewport_size({'width':393,'height':available})
            physical_screen(393,screen_height)
            geometry()
            # Fest has two targets in the same grid, with actual navigation taps.
            page.get_by_role('button',name='Сменить формат · Окта-Брю').click()
            dialog=page.get_by_role('dialog')
            dialog.locator('.format-option.fest').click()
            dialog.get_by_role('button',name='Открыть формат').click()
            page.locator('.fest-home').wait_for()
            page.locator('.fest-home').get_by_role('button',name='Чат',exact=True).click()
            geometry(count=2)
            nav.locator('button').nth(1).locator('span').last.click()
            geometry(count=2)
            nav.locator('button').nth(0).locator('span').last.click()
            page.locator('.fest-home').wait_for()
            page.get_by_role('button',name='Сменить формат · Окта-Фест').click()
            dialog=page.get_by_role('dialog');dialog.locator('.format-option.brew').click()
            dialog.get_by_role('button',name='Открыть формат').click()
            page.locator('.page-overview').wait_for()
            geometry()
            assert not errors, errors
            print(f'WebKit {name}: available={available}, screen={screen_height}, safe={safe_bottom}, gap={expected}; taps, keyboard and recovery passed',flush=True)


def main():
    with shared['staff_preview']() as origin,sync_playwright() as pw:
        browser=pw.webkit.launch(executable_path=os.getenv('WEBKIT_PATH'))
        try:check_bottom_navigation(browser,origin)
        finally:browser.close()


if __name__=='__main__':main()
