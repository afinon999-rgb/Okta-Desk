"""Owner matrix form with fictional amounts, private APIs and independent date drafts."""
import os
import re
from pathlib import Path
import runpy
import shutil
import sqlite3
import uuid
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
def check_membership_and_inheritance(browser,origin,dbpath):
    page=browser.new_page(viewport={"width":360,"height":720})
    def open_form():
        page.goto(origin+'/#payroll')
        page.get_by_role('button',name='Ставки и квалификация',exact=True).click()
        dialog=page.get_by_role('dialog',name='Ставки и квалификация',exact=True)
        expect(dialog.get_by_label('КМВ · Бариста · У / В, ₽',exact=True)).to_be_visible()
        return dialog
    def saved(dialog):
        with page.expect_response('**/api/payroll/matrix') as result:
            dialog.get_by_role('button',name='Сохранить все настройки',exact=True).click()
        assert result.value.status==200,result.value.text()
        expect(dialog.get_by_text('Настройки сохранены. Закрытые недели не изменились.',exact=True)).to_be_visible()
        return result.value
    dialog=open_form()
    initial=page.request.get(origin+'/api/payroll/matrix').json()
    current,future=initial['day'],initial['nextDay']
    bar=dialog.get_by_label('КМВ · Бариста · У / В, ₽',exact=True)
    other=dialog.get_by_label('Москва · Официант · полный день, ₽',exact=True)
    yam=dialog.get_by_label('Включить Ям в расчёт',exact=True)
    bar.fill('111.25');other.fill('222.75');yam.check()
    dialog.get_by_text('Квалификация кухни',exact=True).click()
    choose(page,'Коллега Альфа','1 станция')
    first=saved(dialog).json()['id']
    choose(page,'Действует с',future+' · следующая неделя')
    expect(bar).to_have_value('111.25');expect(other).to_have_value('222.75');expect(yam).to_be_checked()
    # An edit of one inherited field must keep all other values and the opt-in flag.
    bar.fill('333.25');saved(dialog)
    value=page.request.get(origin+'/api/payroll/matrix').json()
    assert value['byDay'][future]['rules']['amounts']['moscow.waiter.full']==22275
    assert value['byDay'][future]['rules']['includeYam'] is True
    with sqlite3.connect(dbpath) as db,db:
        db.execute("UPDATE members SET home_format='fest',active_format='fest',dual_access=0 WHERE id='chat-alpha'")
    page.reload();dialog=open_form()
    bar=dialog.get_by_label('КМВ · Бариста · У / В, ₽',exact=True)
    other=dialog.get_by_label('Москва · Официант · полный день, ₽',exact=True)
    yam=dialog.get_by_label('Включить Ям в расчёт',exact=True)
    value=page.request.get(origin+'/api/payroll/matrix').json()
    assert all(p['id']!='chat-alpha' for p in value['people'])
    assert value['byDay'][current]['rules']['qualifications']['chat-alpha']=='one'
    choose(page,'Действует с',future+' · следующая неделя')
    bar.fill('444.25')
    choose(page,'Действует с',current+' · открытая неделя')
    posted=saved(dialog).request.post_data_json
    assert 'chat-alpha' not in posted['rules']['qualifications']
    choose(page,'Действует с',future+' · следующая неделя')
    expect(bar).to_have_value('444.25');expect(other).to_have_value('222.75');expect(yam).to_be_checked()
    posted=saved(dialog).request.post_data_json
    assert 'chat-alpha' not in posted['rules']['qualifications']
    # The archived version and the server's validation of foreign IDs stay unchanged.
    with sqlite3.connect(dbpath) as db:
        import json
        archived=json.loads(db.execute('SELECT body FROM board_entries WHERE id=?',(first,)).fetchone()[0])
    assert archived['rules']['qualifications']['chat-alpha']=='one'
    value=page.request.get(origin+'/api/payroll/matrix').json()
    rules=value['byDay'][current]['rules']
    rules['amounts']={k:'' if v is None else str(v/100) for k,v in rules['amounts'].items()}
    rules['qualifications']['foreign-person']='one'
    rejected=page.request.post(origin+'/api/payroll/matrix',data={'id':str(uuid.uuid4()),'previous':value['head'],'day':current,'rules':rules})
    assert rejected.status==400,rejected.text()
    page.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        for name in ('chromium','webkit'):
            browser=getattr(pw,name).launch(**({'executable_path':os.getenv('CHROMIUM_PATH') or shutil.which('chromium')} if name=='chromium' else {}))
            with shared['staff_preview']() as origin:
                check(browser,origin)
            holder={}
            def prepare(dbpath):
                holder['dbpath']=dbpath
                with sqlite3.connect(dbpath) as db,db:
                    db.execute("UPDATE members SET role='cook' WHERE id='chat-alpha'")
            with shared['staff_preview'](chat_colleagues=True,prepare=prepare) as origin:
                check_membership_and_inheritance(browser,origin,holder['dbpath'])
            browser.close()
            print(name+': original matrix checks, inherited defaults and stale qualification cleanup passed',flush=True)
