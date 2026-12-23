"""Verify the actual Mobile settings functions using a fresh browser origin and synthetic accounts."""

import os
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright

CLIENT = Path(__file__).resolve().parents[2] / "src/client"
ORIGIN = "http://localhost:8734"
MODULES = {"mobile-settings.js", "request-deadline.js", "chat-push-offer.js", "drafts.js", "mention-text.js"}

def serve(route):
    name = route.request.url.removeprefix(ORIGIN + "/")
    if name in MODULES:
        return route.fulfill(path=CLIENT / name, content_type="text/javascript")
    if not name:
        return route.fulfill(body="<!doctype html><title>Isolated fixture</title>", content_type="text/html")
    return route.abort()

def exercise(browser):
    context = browser.new_context(user_agent="Synthetic Android OktaDeskMobile OktaDesk/12")
    context.route("**/*", serve)
    page = context.new_page()
    page.goto(ORIGIN)
    result = page.evaluate("""async () => {
      const m = await import('/mobile-settings.js'), p = await import('/chat-push-offer.js');
      await m.initializeMobileSettings();
      localStorage.setItem(p.pushScopeKey('old'), 'all');
      const imported = p.savedPushScope('old') === 'all';
      const first=p.rememberPushScope('a','mentions'), second=p.rememberPushScope('a','all');
      const pending=m.mobileSaveState(window)==='saving';
      const receipt=await second && await first;
      const before=p.savedPushScope('a')==='all' && p.savedPushScope('b')===null;
      await m.writeDeviceSetting('okta-letters/a','synthetic-private-a');
      await m.writeDeviceSetting('okta-letters/b','synthetic-private-b');
      const put=m.writeDeviceSetting(p.pushScopeKey('old'),'mentions');
      const del=m.writeDeviceSetting(p.pushScopeKey('old'),null);
      await Promise.all([put,del]);
      const drafts=await import('/drafts.js');
      const key=drafts.draftKey('a','room');
      drafts.editDraft(key,{text:'synthetic unsent'});
      const blocked=drafts.hasUnsentMobileDraft();
      drafts.forgetDrafts('a');
      return {imported,pending,receipt,before,blocked,cleared:!drafts.hasUnsentMobileDraft(),
        committed:m.mobileSaveState(window)==='ready'};
    }""")
    assert all(result.values()), result
    page.reload()
    result = page.evaluate("""async () => {
      const m=await import('/mobile-settings.js'), p=await import('/chat-push-offer.js');
      await m.initializeMobileSettings();
      const isolation=m.readDeviceSetting('okta-letters/b')===null;
      await m.loadLetterSettings('a');
      const receipts=m.readDeviceSetting('okta-letters/a')==='synthetic-private-a'
        && m.readDeviceSetting('okta-letters/b')===null;
      const recovered=p.savedPushScope('a')==='all' && p.savedPushScope('old')===null;
      const tx=IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction=function(...args){
        if(args[1]==='readwrite')throw new DOMException('Synthetic quota failure','QuotaExceededError');
        return tx.apply(this,args);
      };
      const rejected=await m.writeDeviceSetting(p.pushScopeKey('a'),'mentions')===false
        && m.mobileSaveState(window)==='error';
      IDBDatabase.prototype.transaction=tx;
      const retry=m.mobileSaveState(window,true)==='saving';
      while(m.mobileSaveState(window)==='saving')await new Promise(r=>setTimeout(r,0));
      return {isolation,receipts,recovered,rejected,retry,ready:m.mobileSaveState(window)==='ready'};
    }""")
    assert all(result.values()), result
    page.reload()
    assert page.evaluate("""async () => {
      const m=await import('/mobile-settings.js');
      await m.initializeMobileSettings();
      return (await import('/chat-push-offer.js')).savedPushScope('a')==='mentions';
    }""")
    context.close()

if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine, executable in ((pw.chromium, os.getenv("CHROMIUM_PATH") or shutil.which("chromium")),
                                   (pw.webkit, os.getenv("WEBKIT_PATH") or None)):
            browser = engine.launch(executable_path=executable)
            try:
                exercise(browser)
                print(engine.name, "commits, reload, account isolation, deletion, unsent draft and quota recovery passed")
            finally:
                browser.close()
