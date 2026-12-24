import sys,json,os,shutil
from playwright.sync_api import sync_playwright
fixture=json.load(sys.stdin)
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path)
  for mode in ['apply','reapply','first','login','recovery','backup']:
   page=browser.new_page(viewport={'width':320,'height':700});page.set_default_timeout(6000);errors=[];writes=[]
   page.on('pageerror',lambda error:errors.append(str(error)))
   def route(r):
    if '/privacy.html' in r.request.url:r.fulfill(body=fixture['privacy'],content_type='text/html')
    elif '/api/auth/workplaces?' in r.request.url:r.fulfill(json={'workplaces':[{'id':'synthetic','name':'Учебная точка'}]})
    elif '/api/' in r.request.url:
     if r.request.method=='POST':writes.append(r.request.post_data_json)
     r.fulfill(status=503,json={'error':'Синтетический отказ'})
    elif r.request.resource_type=='document':r.fulfill(body='<style>html,body,#root{height:100%}'+fixture['css']+'</style><div id="root"></div><script>'+fixture['js']+'</script>',content_type='text/html')
    else:r.abort()
   page.context.route('**/*',route);page.goto('https://fixture.test/#'+mode)
   trigger=page.get_by_role('button',name='Как обрабатываются данные',exact=True);trigger.wait_for();assert trigger.count()==1
   # The notice is available before entering any personal fields.
   trigger.click();dialog=page.get_by_role('dialog',name='Как обрабатываются данные',exact=True);dialog.wait_for();assert not writes
   page.keyboard.press('Escape');dialog.wait_for(state='detached');assert trigger.evaluate('(x)=>x===document.activeElement')
   email=page.locator('input[name=email]')
   if email.count() and email.get_attribute('readonly') is None:email.fill('synthetic@test.invalid')
   for name,value in [('full_name','Учебный Сотрудник'),('phone','+79990000000'),('birth_date','01.01.1990'),('password','SyntheticPassword123!'),('confirm_password','SyntheticPassword123!'),('code','SYNTHETIC-CODE')]:
    field=page.locator('[name="'+name+'"]')
    if field.count():field.fill(value)
   if mode in ['apply','reapply']:
    page.locator('input[name=format][value=brew]').check()
   if mode in ['apply','reapply','first']:
    page.get_by_text('Учебная точка',exact=True).click();page.locator('select[name=gender]').select_option('male');page.locator('select[name=role]').select_option('barista')
   snapshot=page.locator('form').evaluate('(form)=>Array.from(new FormData(form).entries())')
   page.evaluate("document.documentElement.style.fontSize='175%'")
   bottom=page.get_by_role('button',name='Обработка данных перед отправкой',exact=True) if mode in ['apply','reapply','first'] else trigger
   bottom.scroll_into_view_if_needed();bottom.click();dialog=page.get_by_role('dialog',name='Как обрабатываются данные',exact=True);dialog.wait_for();assert not writes
   assert dialog.evaluate('(d)=>d.scrollHeight>d.clientHeight')
   with page.expect_popup() as popup_event:dialog.get_by_role('link',name='Открыть памятку отдельной страницей').click()
   popup=popup_event.value;popup.get_by_role('heading',name='Как обрабатываются данные',exact=True).wait_for();assert popup.locator('form,input,script').count()==0;popup.close()
   dialog.get_by_role('button',name='Закрыть',exact=True).click();dialog.wait_for(state='detached');assert bottom.evaluate('(x)=>x===document.activeElement')
   assert page.locator('form').evaluate('(form)=>Array.from(new FormData(form).entries())')==snapshot
   assert page.url.endswith('#'+mode) and not errors,(mode,errors)
   page.locator('form button[type=submit],form button.button.primary').last.click();page.wait_for_timeout(120)
   assert len(writes)==1,(engine.name,mode,len(writes))
   page.close()
  browser.close();print(engine.name+': 6 notice/form/focus/public-page scenarios passed')
