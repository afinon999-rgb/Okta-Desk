// The simulator reads this label without touching the page before the native back gesture.
const marker = document.createElement('p');
marker.style.cssText = 'position:fixed;top:4rem;left:1rem;max-width:calc(100% - 2rem);overflow-wrap:anywhere;z-index:9999;background:white;color:black;pointer-events:none';
document.body.append(marker);
function reportRoute() {
  marker.textContent = 'QA route ' + location.hash;
}
window.addEventListener('hashchange', reportRoute);
window.addEventListener('popstate', reportRoute);
reportRoute();

// Only the ordinary-entry test has to prove that a native tap reached this document.
if (new URLSearchParams(location.search).get('qa') === 'normal-chat') {
  const input = document.createElement('p');
  input.style.cssText = 'position:fixed;bottom:0;left:0;max-width:100%;overflow:hidden;white-space:nowrap;pointer-events:none;margin:0';
  document.body.append(input);
  const prefix = 'QA input ' + performance.timeOrigin.toFixed(0) + ' ';
  input.textContent = prefix + 'idle';
  const events = [];
  let reportTimer;
  function record(entry) {
    if (events.length >= 12) return;
    events.push(entry);
    clearTimeout(reportTimer);
    // Changing the DOM during a native tap can itself disturb click synthesis in Safari.
    reportTimer = setTimeout(() => { input.textContent = prefix + events.join(' '); }, 350);
  }
  let firstMove = true;
  for (const kind of ['pointerdown', 'touchstart', 'touchmove', 'pointerup', 'touchend', 'pointercancel', 'touchcancel', 'click']) {
    window.addEventListener(kind, event => {
      if (!event.isTrusted) return;
      if (kind === 'touchstart') firstMove = true;
      if (kind === 'touchmove' && !firstMove) return;
      if (kind === 'touchmove') firstMove = false;
      const strip = event.target.closest?.('[data-swipe-tabs]');
      const target = strip ? 'tabs' : event.target.closest?.('.chat-list-row') ? 'row' : event.target.nodeName;
      const p = event.changedTouches?.[0] ?? event;
      record(kind + ':' + target + '@' + Math.round(p.clientX) + ',' + Math.round(p.clientY) + (kind === 'touchmove' ? '/cancelable=' + event.cancelable : ''));
    }, { capture: true, passive: true });
  }
  window.addEventListener('hashchange', () => record('route'));
}
