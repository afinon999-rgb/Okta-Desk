import json,sys,os,shutil
from playwright.sync_api import sync_playwright
payload=json.load(sys.stdin)
with sync_playwright() as pw:
 for engine,path in [(pw.chromium,os.getenv('CHROMIUM_PATH') or shutil.which('chromium')),(pw.webkit,os.getenv('WEBKIT_PATH') or None)]:
  browser=engine.launch(executable_path=path)
  for width in [280,320]:
   page=browser.new_page(viewport={'width':width,'height':1000})
   page.set_content('<style>'+payload['css']+'</style>'+payload['html'])
   for scale in [100,175]:
    page.evaluate('(scale)=>document.documentElement.style.fontSize=scale+"%"',scale)
    result=page.evaluate('''()=>{const f=document.querySelector('form'),role=[...f.querySelectorAll('label')].find(l=>l.textContent.includes('Роль на смене')),select=role.querySelector('select');return {overflow:document.documentElement.scrollWidth>innerWidth+1,roleWidth:role.getBoundingClientRect().width,formWidth:f.getBoundingClientRect().width,selectWidth:select.getBoundingClientRect().width,buttons:[...document.querySelectorAll('button')].map(b=>b.getBoundingClientRect().height)}}''')
    assert not result['overflow'],(engine.name,width,scale,result)
    assert abs(result['roleWidth']-result['formWidth'])<=2,(engine.name,width,scale,result)
    assert result['selectWidth']<=result['roleWidth']+1,(engine.name,width,scale,result)
    assert all(v>=44 for v in result['buttons']),(engine.name,width,scale,result)
   page.close()
  browser.close()
  print(engine.name+' source form 280/320 at 100/175 percent passed')
