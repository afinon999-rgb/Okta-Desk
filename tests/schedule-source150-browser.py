import json,sys,os,shutil
from playwright.sync_api import sync_playwright
fixture=json.load(sys.stdin)
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path)
  for width in [280,320]:
   page=browser.new_page(viewport={'width':width,'height':1000})
   page.route('**/*',lambda route:route.abort())
   page.set_content('<style>'+fixture['css']+'</style>'+fixture['html'])
   for scale in [100,175]:
    page.evaluate('(scale)=>document.documentElement.style.fontSize=scale+"%"',scale)
    result=page.evaluate('''()=>({overflow:document.documentElement.scrollWidth>innerWidth+1,actions:[...document.querySelectorAll('.schedule-access .button')].map(e=>e.getBoundingClientRect().height),readonly:document.querySelector('textarea').readOnly})''')
    assert not result['overflow'] and result['readonly'] and all(h>=44 for h in result['actions']),(engine.name,width,scale,result)
   page.set_content('<style>'+fixture['css']+'</style>'+fixture['row'])
   for scale in [100,175]:
    page.evaluate('(scale)=>document.documentElement.style.fontSize=scale+"%"',scale)
    result=page.evaluate('''()=>({overflow:document.documentElement.scrollWidth>innerWidth+1,actions:[...document.querySelectorAll('a,button')].map(e=>({w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height})),href:document.querySelector('a').href})''')
    assert not result['overflow'] and all(a['w']>=44 and a['h']>=44 for a in result['actions']),(engine.name,width,scale,result)
    assert result['href']=='https://docs.google.com/spreadsheets/d/synthetic_fixture_150/edit'
    page.locator('a').focus()
    page.keyboard.press('Tab')
    assert page.evaluate('document.activeElement.getAttribute("aria-label")')=='Другие способы открыть таблицу'
    page.keyboard.press('Tab')
    assert page.evaluate('document.activeElement.getAttribute("aria-label")')=='Обновить график смен'
   page.close()
  browser.close()
  print(engine.name+' source access dialog 280/320 at 100/175 percent passed')
