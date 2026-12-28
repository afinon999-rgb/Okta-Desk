"""Synthetic mobile input regression. It does not confirm physical iOS windows."""
import os
import argparse
from pathlib import Path
import runpy
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
shared=runpy.run_path(str(ROOT/'scripts/check-workspace-ui.py'))
TOUCH="""el=>{
    const r=el.getBoundingClientRect(),p={identifier:91,clientX:r.left+r.width/2,clientY:r.bottom-.5},at=performance.now();
    for(const [type,touches,time] of [['touchstart',[p],at],['touchend',[],at+50]]){
        const e=new Event(type,{bubbles:true,cancelable:true});Object.assign(e,{touches,changedTouches:[p]});
        Object.defineProperty(e,'timeStamp',{value:time});el.dispatchEvent(e);
    }
}"""


def cold_first_taps(page,origin,height,screen_height,bottom):
    padding=min(16,bottom)
    physical=None
    # A fast state reply can replace launch before it ever paints. Hold only
    # this synthetic document's first state request until its first visible rAF.
    page.add_init_script("""(()=>{
        if(location.protocol!=='http:'||sessionStorage.getItem('check-launch-paint')!=='yes')return;
        sessionStorage.removeItem('check-launch-paint');
        const nativeFetch=fetch.bind(window);
        const pending=new Promise(resolve=>{window.releaseLaunchState=resolve;});
        let firstState=true;
        window.fetch=async(request,...args)=>{
            if(firstState&&new URL(request?.url||request,location.href).pathname==='/api/state'){
                firstState=false;await pending;
            }
            return nativeFetch(request,...args);
        };
    })()""")
    # Each navigation starts a new document; no Home button warms hit testing.
    for selector,expected in [('.board-actions .account-button','dialog'),('.mobile-nav button:nth-child(2)','chat')]:
        page.evaluate("sessionStorage.setItem('check-launch-paint','yes')")
        page.goto('about:blank')
        page.goto(origin+'/#overview')
        page.wait_for_function('launchStates.some(state=>state.painted && !state.hidden && !state.navHidden)',timeout=5000)
        launch=page.evaluate('launchStates.find(state=>state.painted && !state.hidden && !state.navHidden)')
        assert launch and launch['padding']==padding and abs(launch['bottom']-height)<1,launch
        assert launch['position']=='absolute' and abs(launch['width']-393)<1,launch
        assert all(r[2]>=44 and r[3]>=44 for r in launch['targets']),launch
        page.evaluate('releaseLaunchState()')
        page.locator('.board-grid').wait_for()
        page.wait_for_function("document.querySelector('#session-check').hidden && document.querySelector('#session-check').inert")
        assert page.evaluate('navigator.standalone===true && matchMedia("(display-mode: standalone)").matches')
        assert page.evaluate('launchStates.some(state=>!state.hidden)'), 'real session-check was never shown'
        main=page.locator('.mobile-nav button').evaluate_all('buttons=>buttons.map(b=>{const r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})')
        assert len(main)==len(launch['targets'])==5,(launch,main)
        for before,after in zip(launch['targets'],main):
            assert all(abs(a-b)<=1 for a,b in zip(before,after)),('launch handoff',before,after)
        physical=[[r[0],r[1]+screen_height-height,r[2],r[3]] for r in main]
        assert all(abs(r[1]+r[3]-(screen_height-padding))<1 for r in physical),physical
        target=page.locator(selector)
        box=target.bounding_box();x=box['x']+box['width']/2;y=box['y']+box['height']/2
        assert target.evaluate('(el)=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}')
        page.touchscreen.tap(x,y)
        if expected=='dialog':page.get_by_role('dialog').wait_for()
        else:page.locator('.chat-screen').wait_for()
    page.goto('about:blank')
    page.goto(origin+'/#overview');page.locator('.board-grid').wait_for()
    print('Cold document: launch/main bounds match; first touchscreen taps on both panels, real gate hidden and inert',flush=True)
    return physical


def home_first_taps(page):
    # The first Home input must work with the original viewport metadata.
    page.evaluate("window.homeTransitions=0;addEventListener('hashchange',()=>homeTransitions++)")
    nav=page.locator('.mobile-nav button')
    for index in [2,1,3,4]:
        for part in ['svg path','span:last-child']:
            page.locator('.mobile-nav button').first.tap()
            page.locator('main.page-overview').wait_for()
            page.evaluate("document.querySelector('#main-workspace').scrollTop=160")
            page.wait_for_timeout(80)
            page.evaluate('window.homeTransitions=0')
            target=nav.nth(index)
            target.evaluate("""(el,part)=>{
                const target=el.querySelector(part)||el, r=target.getBoundingClientRect();
                const p={identifier:91,clientX:r.left+r.width/2,clientY:r.top+r.height/2},at=performance.now();
                if(!el.contains(document.elementFromPoint(p.clientX,p.clientY)))throw Error('Home target is obscured');
                for(const [type,touches,time] of [['touchstart',[p],at],['touchend',[],at+50]]){
                    const e=new Event(type,{bubbles:true,cancelable:type!=='touchend'});Object.assign(e,{touches,changedTouches:[p]});
                    Object.defineProperty(e,'timeStamp',{value:time});target.dispatchEvent(e);
                }
                document.dispatchEvent(new Event('scroll'));
                el.closest('.mobile-nav').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:1,clientX:p.clientX,clientY:p.clientY}));
            }""",part)
            page.wait_for_function('index=>document.querySelectorAll(".mobile-nav button")[index].getAttribute("aria-current")==="page"',arg=index)
            assert page.evaluate('homeTransitions')==1,(index,part)
            page.wait_for_timeout(450)
            assert page.evaluate('homeTransitions')==1,'no duplicate navigation'
    nav.first.tap();page.locator('main.page-overview').wait_for()
    page.evaluate("document.querySelector('#main-workspace').scrollTop=160;window.scrollTo(0,160)")
    page.wait_for_timeout(80)
    nav.first.tap()
    assert page.evaluate('document.querySelector("#main-workspace").scrollTop+scrollY')==0
    print('Home: first icon/SVG and label taps, scroll/return, no duplicate transitions',flush=True)


def mention_deadline(page):
    feed={'items':[],'total':0,'unread_letters':0}
    def activity(route):route.fulfill(json=feed)
    page.route('**/api/activity?*',activity)
    def state(route):
        response=route.fetch();data=response.json()
        for topic in data.get('topics',[]):
            if topic.get('id')=='bar':topic['unread']=1
        route.fulfill(response=response,json=data)
    page.route('**/api/state?*',state)
    def show(seq,visible=True):
        item={'seq':seq,'kind':'message','author':'Синтетический автор','topic':'Тест','topic_id':'bar','region':'kmv','created_at':9999999999999,'body':'Тест'}
        feed.update(items=[item],latest=item,total=1)
        refresh()
        if visible:page.locator('.mention-banner').wait_for()
    def refresh():
        with page.expect_response(lambda r:'/api/activity?' in r.url):page.evaluate("dispatchEvent(new Event('online'))")
    profile=page.locator('.board-actions .account-button')
    # Measure DOM lifetime in the browser, independent of host/HTTP round trips.
    page.evaluate("""() => {
        window.mentionDeadlineProbe=new Promise(resolve=>{
            let current=null,shownAt=null,appearances=0,deadlineTimer;
            const finish=elapsed=>{
                observer.disconnect();clearTimeout(deadlineTimer);
                resolve({elapsed,appearances});
            };
            const inspect=()=>{
                const next=document.querySelector('.mention-banner');
                if(next===current)return;
                if(next){
                    appearances++;
                    if(shownAt===null){
                        shownAt=performance.now();
                        deadlineTimer=setTimeout(()=>finish(null),3800);
                    }
                }else if(current&&shownAt!==null)finish(performance.now()-shownAt);
                current=next;
            };
            const observer=new MutationObserver(inspect);
            observer.observe(document.body,{childList:true,subtree:true});inspect();
        });
    }""")
    show(900001)
    page.locator('.mobile-nav button b').wait_for()
    page.wait_for_timeout(2000);refresh()  # confirm the same-seq response without resetting the probe
    timing=page.evaluate('mentionDeadlineProbe')
    assert timing['appearances']==1,timing
    assert timing['elapsed'] is not None and 3100<=timing['elapsed']<3800,timing
    assert page.locator('.mobile-nav button b').inner_text()=='1'
    refresh();page.wait_for_timeout(150);assert page.locator('.mention-banner').count()==0
    show(900002);profile.click();page.get_by_role('dialog').wait_for()
    assert page.locator('.mention-banner').count()==0
    page.wait_for_timeout(3600);page.get_by_role('button',name='Закрыть',exact=True).click()
    assert page.locator('.mention-banner').count()==0
    profile.click();page.get_by_role('dialog').wait_for();show(900003,visible=False)
    page.wait_for_timeout(3600);page.get_by_role('button',name='Закрыть',exact=True).click()
    assert page.locator('.mention-banner').count()==0
    show(900004);page.get_by_role('button',name='Скрыть уведомление чата',exact=True).click();refresh()
    assert page.locator('.mention-banner').count()==0
    show(900005)
    # Model suspended timers by jumping the wall clock, then dispatching resume.
    page.evaluate("window.bannerNow=Date.now;Date.now=()=>bannerNow()+10000;document.dispatchEvent(new Event('visibilitychange'));dispatchEvent(new Event('pageshow'))")
    page.locator('.mention-banner').wait_for(state='detached',timeout=500)
    page.evaluate('Date.now=bannerNow');refresh();assert page.locator('.mention-banner').count()==0
    show(900006);page.locator('.mention-banner-open').click()
    page.wait_for_url('**/#topics/bar?message=900006')
    assert page.locator('.mention-banner').count()==0
    page.unroute_all(behavior='wait')
    page.get_by_role('button',name='Список тем',exact=True).tap()
    page.locator('.mobile-nav button').first.tap();page.locator('main.page-overview').wait_for()
    print(f'Banner: measured {timing["elapsed"]:.1f}ms, same seq, dialog, close, resume, new seq and click; counter retained',flush=True)


def check_mobile_taps(browser,origin,names=None):
    cases=[
        ('iphone-external-insets',393,793,852,59,34,'iphone',True,True,2),
        ('iphone-reserved',393,793,852,59,34,'iphone',True,False,16),
        ('iphone-full',393,852,852,59,34,'iphone',True,False,16),
        ('iphone-zero',393,852,852,0,0,'iphone',True,False,2),
        ('ios-chrome',393,852,852,0,34,'ios-chrome',False,False,16),
        ('android-reserved',393,780,852,24,48,'native18',False,False,2),
        ('android19-reserved',393,780,852,24,48,'native19',False,False,2),
        ('android19-full-inset',393,852,852,0,48,'native19',False,False,48),
        ('android21-reserved',393,780,852,24,48,'native21',False,False,2),
        ('android21-full-inset',393,852,852,0,48,'native21',False,False,48),
        ('android-web-inset',360,800,800,0,48,'android',False,False,48),
        ('android-web-zero',360,800,800,0,0,'android',False,False,2),
        ('ipad-narrow',744,1133,1133,0,34,'ipad',False,False,34),
    ]
    physical_positions={}
    for name,width,height,screen_height,top,bottom,device,installed,response,inset in cases:
        if names and name not in names:continue
        native_code={'native18':18,'native19':19,'native21':21}.get(device,0)
        ua=(shared['ANDROID_AGENT']+(' OktaDeskMobile OktaDesk/'+str(native_code) if native_code else '') if device in ('android','native18','native19','native21') else
            'Mozilla/5.0 ('+('iPad' if device=='ipad' else 'iPhone')+'; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 '+
            ('CriOS/130.0 ' if device=='ios-chrome' else 'Version/18.0 ')+'Mobile/15E148 Safari/604.1')
        with browser.new_context(viewport={'width':width,'height':height},screen={'width':width,'height':screen_height},
                                 user_agent=ua,is_mobile=True,has_touch=True) as context:
            context.add_init_script(r"""(()=>{
                const media=matchMedia.bind(window),supports=CSS.supports.bind(CSS);
                window.matchMedia=q=>/^\(display-mode:\s*standalone\)$/.test(q)?{matches:INSTALLED}:media(q);
                Object.defineProperty(navigator,'standalone',{configurable:true,value:INSTALLED});
                CSS.supports=(...args)=>args[0]==='-webkit-touch-callout'?APPLE:supports(...args);
                window.tapEvents=[];window.metaWrites=[];window.launchStates=[];
                document.addEventListener('click',e=>tapEvents.push({label:e.target.closest('button')?.getAttribute('aria-label')||e.target.closest('button')?.textContent?.trim(),trusted:e.isTrusted,detail:e.detail}),true);
                document.addEventListener('DOMContentLoaded',()=>{
                    const gate=document.querySelector('#session-check');if(!gate)return;
                    const record=(painted=false)=>{
                        const nav=gate.querySelector('.launch-nav');
                        launchStates.push({painted:painted===true,hidden:gate.hidden,inert:gate.inert,navHidden:nav.hidden,
                            bottom:nav.getBoundingClientRect().bottom,width:nav.getBoundingClientRect().width,position:getComputedStyle(nav).position,padding:parseFloat(getComputedStyle(nav).paddingBottom),
                            targets:[...nav.querySelectorAll('button')].map(b=>{const r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})});
                    };record();
                    // DOMContentLoaded may precede stylesheet loading in WebKit;
                    // only the first rendering frame is the launch paint contract.
                    // Styles may attach two frames after the entry script. A hidden gate
                    // must not stop observation before launch is even initialized.
                    let frame;
                    function sample(){
                        frame=undefined;
                        if(gate.hidden)return;
                        record(true);
                        if(gate.querySelector('.launch-nav').hidden)frame=requestAnimationFrame(sample);
                    }
                    function changed(){
                        record();
                        if(!gate.hidden&&frame===undefined)frame=requestAnimationFrame(sample);
                    }
                    changed();
                    new MutationObserver(changed).observe(gate,{attributes:true,attributeFilter:['hidden','inert']});
                    const meta=document.querySelector('meta[name=viewport]');window.initialViewport=meta.content;
                    new MutationObserver(()=>{
                        metaWrites.push(meta.content);
                    }).observe(meta,{attributes:true,attributeFilter:['content']});
                });
                window.testKeyboard=(height,top=0)=>{
                    for(const [key,value] of Object.entries({height,offsetTop:top}))Object.defineProperty(visualViewport,key,{configurable:true,value});
                    visualViewport.dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('scroll'));
                };
                window.clearKeyboard=()=>{
                    delete visualViewport.height;delete visualViewport.offsetTop;
                    visualViewport.dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('scroll'));
                };
            })()""".replace('INSTALLED','true' if installed else 'false').replace('APPLE','true' if 'iphone' in device or device in ('ios-chrome','ipad') else 'false'))
            def model(route):
                r=route.fetch();css=(r.text().replace('env(safe-area-inset-top,0px)',f'var(--test-top,{top}px)')
                    .replace('env(safe-area-inset-bottom,0px)',f'var(--test-bottom,{bottom}px)'))
                if installed:css=css.replace('(display-mode:standalone)','(min-width:0px)').replace('(-webkit-touch-callout:none)','(display:grid)')
                route.fulfill(response=r,body=css)
            context.route('**/*.css',model)
            page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            direct=page.request.post(origin+'/api/direct',headers={'Origin':origin},data={'person_id':'chat-alpha'})
            assert direct.ok,direct.text();direct_id=direct.json()['id']
            page.goto(origin+'/#overview');page.locator('.board-grid').wait_for()
            if native_code:
                assert page.evaluate('navigator.userAgent').endswith(' OktaDeskMobile OktaDesk/'+str(native_code))
                assert page.locator('html').get_attribute('data-mobile-native18') is not None
                # WebView delegates APK updates to its native shell, even when the registry is newer.
                page.wait_for_timeout(450)
                assert page.get_by_role('dialog',name='Доступно обновление',exact=True).count()==0
                assert page.get_by_role('complementary',name='Обновление для Android',exact=True).count()==0
            if device=='iphone' and installed:
                physical_positions[name]=cold_first_taps(page,origin,height,screen_height,bottom)
            if name in ('iphone-external-insets','android-web-zero'):home_first_taps(page)
            legacy=installed and screen_height-height==top and top>0
            assert page.evaluate("document.querySelector('meta[name=viewport]').content===initialViewport")
            assert page.evaluate('metaWrites')==[]
            if response:
                # Model an external iOS env change without any meta write.
                page.evaluate("""()=>{
                    for(const side of ['top','bottom'])document.documentElement.style.setProperty('--test-'+side,'0px');
                    dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('resize'));
                }""")
                page.wait_for_function("!document.documentElement.hasAttribute('data-system-inset-reserved')")
                page.wait_for_function("parseFloat(getComputedStyle(document.querySelector('.mobile-nav')).paddingBottom)===0")
                assert page.evaluate('metaWrites')==[]
            profile=page.locator('.board-actions .account-button')
            if name=='iphone-external-insets':
                for _ in range(3):
                    profile.click();page.get_by_role('dialog').wait_for();page.get_by_role('button',name='Закрыть',exact=True).click()
                    box=profile.bounding_box();x=box['x']+box['width']/2;y=box['y']+box['height']/2
                    page.mouse.move(x,y);page.mouse.down();page.wait_for_timeout(235)
                    assert page.evaluate('([el,x,y])=>el.contains(document.elementFromPoint(x,y))',[profile.element_handle(),x,y])
                    assert abs(profile.bounding_box()['y']-box['y'])<.1
                    page.mouse.up();page.get_by_role('dialog').wait_for();page.get_by_role('button',name='Закрыть',exact=True).click()
                assert page.evaluate('metaWrites')==[]
                accepted=profile.evaluate('''async el=>{
                    let count=0;const listener=()=>count++;el.addEventListener('click',listener);
                    const r=el.getBoundingClientRect(),p={identifier:91,clientX:r.left+r.width/2,clientY:r.bottom-.5},at=performance.now();
                    for(const [type,touches,time] of [['touchstart',[p],at],['touchend',[],at+50]]){
                        const e=new Event(type,{bubbles:true,cancelable:true});Object.assign(e,{touches,changedTouches:[p]});
                        Object.defineProperty(e,'timeStamp',{value:time});el.dispatchEvent(e);
                    }
                    await new Promise(resolve=>setTimeout(resolve,450));
                    const late=new MouseEvent('click',{bubbles:true,cancelable:true,detail:1,clientX:p.clientX,clientY:p.clientY});
                    el.dispatchEvent(late);el.removeEventListener('click',listener);
                    return [count,late.defaultPrevented];
                }''')
                assert accepted==[1,True],accepted
                page.get_by_role('dialog').wait_for(timeout=1500)
                page.get_by_role('button',name='Закрыть',exact=True).click()
                nav=page.locator('.mobile-nav button').nth(2);nav.evaluate(TOUCH);page.locator('main.page-schedule').wait_for()
                assert page.get_by_role('navigation',name='Разделы материалов').get_by_role('button',name='График смен',exact=True).get_attribute('aria-current')=='page'
                assert '#materials/schedule' in page.url
                page.get_by_role('group',name='Направление графика').wait_for()
                assert page.evaluate('metaWrites')==[]
            if name=='iphone-external-insets':
                page.locator('.mobile-nav button').first.tap();page.locator('main.page-overview').wait_for()
                mention_deadline(page)
            sends=[];page.on('request',lambda r:sends.append(r.url) if r.method=='POST' and '/api/message?' in r.url else None)
            for kind,route in [('shared','topics/bar'),('direct','topics/'+direct_id)]:
                page.evaluate('route=>location.hash=route',route);field=page.get_by_role('textbox',name='Сообщение',exact=True);field.wait_for()
                title=page.locator('.thread-topic-title');head=page.locator('.thread-head')
                for button in [title,*([page.get_by_role('button',name='Профиль собеседника',exact=True)] if kind=='direct' else [])]:
                    box=button.bounding_box();assert box['width']>=44 and box['height']>=44,(name,kind,box)
                    assert button.evaluate('el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+r.width/2,r.bottom-.5))}')
                page.wait_for_function("""()=>{
                    const a=document.createRange(),b=document.createRange(),title=document.querySelector('.thread-topic-title span'),small=document.querySelector('.thread-head .row-copy small');
                    a.selectNodeContents(title);b.selectNodeContents(small);
                    return Math.max(...[...a.getClientRects()].map(r=>r.bottom))<=small.getBoundingClientRect().top+1;
                }""")
                if width<760:assert head.bounding_box()['height']<=max(62,max(7,0 if legacy and response else top)+7+44)+1,(name,head.bounding_box())
                page.wait_for_function('expected=>Math.abs(parseFloat(getComputedStyle(document.querySelector(".composer")).paddingBottom)-expected)<.1',arg=inset)
                if name=='iphone-external-insets':assert page.evaluate('metaWrites')==[]
                if native_code:
                    assert (page.locator('html').get_attribute('data-nav-native-inset-reserved') is not None)==(height<screen_height)
                    page.evaluate("Object.defineProperty(visualViewport,'scale',{configurable:true,value:1.25});visualViewport.dispatchEvent(new Event('resize'))")
                    page.wait_for_function('expected=>Math.abs(parseFloat(getComputedStyle(document.querySelector(".composer")).paddingBottom)-expected)<.1',arg=bottom)
                    assert page.locator('html').get_attribute('data-nav-native-inset-reserved') is None
                    page.evaluate("delete visualViewport.scale;visualViewport.dispatchEvent(new Event('resize'))")
                    page.wait_for_function('expected=>Math.abs(parseFloat(getComputedStyle(document.querySelector(".composer")).paddingBottom)-expected)<.1',arg=inset)
                draft='Первая строка\nВторая строка\nТретья строка'
                field.fill(draft);page.evaluate('testKeyboard(330,20)')
                if device!='ipad':page.wait_for_function('parseFloat(getComputedStyle(document.querySelector(".composer")).paddingBottom)===2')
                for button in page.locator('.compose-line button').all():
                    box=button.bounding_box();assert box['width']>=44 and box['height']>=44,(name,kind,box)
                if device in ('iphone','ios-chrome'):
                    emoji=page.get_by_role('button',name='Добавить эмодзи в сообщение',exact=True);emoji.evaluate(TOUCH)
                    page.locator('#message-emoji').wait_for(timeout=1500)
                    emoji.click();assert field.input_value()==draft
                before=len(sends);page.get_by_role('button',name='Отправить сообщение',exact=True).evaluate(TOUCH)
                page.wait_for_timeout(450);assert len(sends)==before,'send has no synthetic fallback'
                page.get_by_role('button',name='Отправить сообщение',exact=True).tap()
                page.wait_for_function('document.querySelector("textarea[aria-label=Сообщение]").value===""')
                assert len(sends)==before+1,'native send runs once'
                field.evaluate('el=>el.blur()');page.evaluate('clearKeyboard()')
                page.wait_for_function('expected=>Math.abs(parseFloat(getComputedStyle(document.querySelector(".composer")).paddingBottom)-expected)<.1',arg=inset)
            assert not errors,errors
            assert page.evaluate('metaWrites')==[]
            assert page.evaluate("document.querySelector('meta[name=viewport]').content===initialViewport")
            print(f'{name}: shared/direct targets44, input={inset}, keyboard2, native sends once, viewport stable',flush=True)

    # The OS top band changes available CSS height, but the same real bottom
    # indicator requires identical physical placement in full and short windows.
    if all(name in physical_positions for name in ['iphone-full','iphone-reserved']):
        for full,short in zip(physical_positions['iphone-full'],physical_positions['iphone-reserved']):
            assert all(abs(a-b)<=1 for a,b in zip(full,short)),('physical bottom placement',full,short)


def main():
    args=argparse.ArgumentParser();args.add_argument('--case',action='append');selected=args.parse_args().case
    with shared['staff_preview'](chat_colleagues=True) as origin,sync_playwright() as pw:
        browser=pw.webkit.launch(executable_path=os.getenv('WEBKIT_PATH'))
        try:check_mobile_taps(browser,origin,selected)
        finally:browser.close()


if __name__=='__main__':main()
