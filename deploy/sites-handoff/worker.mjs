import {mobileRelease} from '../../src/server/installer.js';
import release from '../../android/release.json' with {type:'json'};
import archive from '../../android/archive.json' with {type:'json'};
import {androidChannels,installerHeads,latestAndroidPath,legacyAndroidId,androidAppName,androidInstallHint} from '../../src/mobile-install.js';
import quarantine from '../../android/quarantine.json' with {type:'json'};
import links from '../../public/.well-known/assetlinks.json' with {type:'json'};

const previous = 'https://smena-coffee-team.afinon999.chatgpt.site';
const current = 'https://desk.oktabrew.ru';
const download = '/?install=android';
const legacyFile = installerHeads(release,archive).legacy;
const legacy = [release,...archive].find(item=>item.file===legacyFile);
const compatible = legacy && !quarantine.includes(legacy.sha256) ? legacy : null;
const legacyLinks = links.filter(link => link.target.package_name === legacyAndroidId);
const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const mobilePage = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><title>Обновление · Okta-Desk</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100svh;display:grid;align-content:center;padding:22px;background:#efe8da;color:#163448;font:1rem/1.5 system-ui,sans-serif}main{width:min(100%,27rem);margin:auto;padding:clamp(20px,6vw,32px);border:1px solid #cbc5b8;border-radius:18px;background:#faf5ea}strong{color:#09538c}h1{font-size:1.55rem;line-height:1.2;margin:1rem 0 .5rem}p{margin:0 0 1.3rem}a{display:block;text-align:center;text-decoration:none;min-height:44px;padding:10px;border-radius:10px;color:#09538c;font-weight:650}.primary{background:#174c72;color:#fff;margin-bottom:4px}a:focus-visible{outline:3px solid #3e85b5;outline-offset:2px}@media(prefers-color-scheme:dark){body{background:#15232a;color:#eee8da}main{background:#21323d;border-color:#465761}strong,a{color:#a5cdeb}.primary{background:#a5cdeb;color:#162d3e}}</style>
<main><strong>Okta-Desk</strong><h1>Обновите приложение</h1><p>${release.versionCode>=17?'Скачайте '+androidAppName(release)+'. '+androidInstallHint(release):'Скачайте Okta-Desk Mobile. Откройте скачанный APK и подтвердите установку в Android. Если Mobile уже установлена, Android предложит обновить её.'}</p><a class="primary" href="${current}/download/android/latest.apk">Скачать обновление</a><a href="${current}/">Открыть веб-версию</a></main></html>`;
const safeSW = "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));";

function send(request, body, type, status = 200, extra = {}) {
  return new Response(request.method === 'HEAD' ? null : body,
    {status, headers:{...headers, 'Content-Type':type, ...extra}});
}

function go(path) {
  // A fragment in Location prevents a browser from forwarding a legacy reset token.
  return new Response(null,{status:302, headers:{...headers, Location:current + path + '#'}});
}

export default {
  scheduled() {},
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== previous) return new Response(null,{status:421, headers});
    const path = url.pathname;
    if (path === '/api/mobile/release') {
      return mobileRelease(request,env,compatible);
    }
    if (request.method === 'POST' && ['/api/direct/dispatch','/api/schedule/refresh'].includes(path)) {
      return new Response(null,{status:204, headers});
    }
    if (!['GET','HEAD'].includes(request.method)) {
      return send(request,JSON.stringify({error:'Откройте Okta-Desk на desk.oktabrew.ru.'}),'application/json',410);
    }
    if (path === androidChannels.legacy.download) return go(download);
    if (path === latestAndroidPath || path === androidChannels.mobile.download) return go(path);
    if (path === '/api/install/android' || /^\/android\/Okta-Desk-[0-9]+\.[0-9]+\.[0-9]+\.apk$/.test(path)) {
      const checked = await mobileRelease(new Request(request,{method:'GET'}),env,compatible);
      if (!checked.ok) return request.method === 'HEAD' ? new Response(null,{status:checked.status,headers:checked.headers}) : checked;
      return go(download);
    }
    if (path === '/.well-known/assetlinks.json') return send(request,JSON.stringify(legacyLinks),'application/json');
    if (path === '/desk-version.json') return send(request,JSON.stringify({build:HANDOFF_BUILD}),'application/json');
    if (path === '/sw.js') return send(request,safeSW,'application/javascript');
    if (path.startsWith('/api/') || path === '/mcp') {
      return send(request,JSON.stringify({error:'Рабочий адрес приложения — desk.oktabrew.ru.'}),'application/json',410);
    }
    if (path === '/android/check-update' || path === '/' && url.searchParams.get('install') === 'android') return go(download);
    if (path === '/' && url.searchParams.get('notifications') === 'android') return go('/?notifications=android');
    const ua = request.headers.get('User-Agent') || '';
    if (/(?:^|\s)OktaDesk\/\d+(?:\s|$)/.test(ua) || /Android/i.test(ua) && /^\d+$/.test(url.searchParams.get('desk_android') || '')) {
      return send(request,mobilePage,'text/html; charset=utf-8',200,{'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
    }
    const knownPath = path.replace(/\/$/,'');
    return go(['/register','/recover'].includes(knownPath) ? knownPath : '/');
  }
};
