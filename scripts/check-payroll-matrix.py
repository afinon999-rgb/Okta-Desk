"""Owner matrix form with fictional amounts, private APIs and independent date drafts."""
import os
import re
from pathlib import Path
import runpy
import shutil
from playwright.sync_api import sync_playwright,expect
ROOT=Path(__file__).resolve().parents[1]
shared=runpy.run_path(str(ROOT/'scripts/check-workspace-ui.py'))
def choose(page,field,name):
    page.get_by_role('combobox',name=re.compile('^'+re.escape(field)+', ')).click()
    page.get_by_role('option',name=name,exact=True).click()
def check(browser,origin):
    page=browser.new_page(viewport={"width":360,"height":720})
    page.goto(origin+'/#payroll')
    page.get_by_role('button',name='Ставки и квалификация',exact=True).click()
    dialog=page.get_by_role('dialog',name='Ставки и квалификация',exact=True)
    amount=dialog.get_by_label('КМВ · Бариста · У / В, ₽',exact=True)
    expect(amount).to_be_visible()
    initial=page.request.get(origin+'/api/payroll/matrix').json()
    current,future=initial['day'],initial['nextDay']
    amount.fill('123,45')
    choose(page,'Действует с',future+' · следующая неделя')
    amount.fill('222')
    choose(page,'Действует с',current+' · открытая неделя')
    expect(amount).to_have_value('123,45')
    choose(page,'Действует с',future+' · следующая неделя')
    expect(amount).to_have_value('222')
    dialog.get_by_role('button',name='Сохранить все настройки',exact=True).click()
    expect(dialog.get_by_text('Настройки сохранены. Закрытые недели не изменились.',exact=True)).to_be_visible()
    expect(amount).to_have_value('222')
    choose(page,'Действует с',current+' · открытая неделя')
    expect(amount).to_have_value('123,45')
    dialog.get_by_role('button',name='Сохранить все настройки',exact=True).click()
    expect(dialog.get_by_text('Настройки сохранены. Закрытые недели не изменились.',exact=True)).to_be_visible()
    expect(amount).to_have_value('123.45')
    value=page.request.get(origin+'/api/payroll/matrix').json()
    assert value['byDay'][current]['rules']['amounts']['kmv.barista.bar']==12345
    assert value['byDay'][future]['rules']['amounts']['kmv.barista.bar']==22200
    # A second save from a GET-derived form preserves cents.
    dialog.get_by_role('button',name='Сохранить все настройки',exact=True).click()
    expect(dialog.get_by_text('Настройки сохранены. Закрытые недели не изменились.',exact=True)).to_be_visible()
    assert page.request.get(origin+'/api/payroll/matrix').json()['byDay'][current]['rules']['amounts']['kmv.barista.bar']==12345
    choose(page,'Действует с',future+' · следующая неделя')
    dialog.get_by_role('button',name='Восстановить предыдущие настройки',exact=True).click()
    expect(dialog.get_by_text('Предыдущие настройки восстановлены.',exact=True)).to_be_visible()
    expect(amount).to_have_value('123.45')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    widths=amount.evaluate('(e)=>[e.getBoundingClientRect().width,e.closest(".field").getBoundingClientRect().width]')
    assert widths[0]>200, widths
    page.close()
if __name__=='__main__':
    with shared['staff_preview']() as origin,sync_playwright() as pw:
        for name in ('chromium','webkit'):
            browser=getattr(pw,name).launch(**({'executable_path':os.getenv('CHROMIUM_PATH') or shutil.which('chromium')} if name=='chromium' else {}))
            check(browser,origin);browser.close();print(name+': owner matrix date drafts, cents roundtrip, versions and future undo passed',flush=True)
