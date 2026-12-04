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

const fixture = new URLSearchParams(location.search).get('qa');
// Report painted icon geometry from the real Safari page. Decorative SVGs are hidden from VoiceOver.
if (fixture === 'diary') {
  const status = document.createElement('p');
  status.style.cssText = 'position:fixed;bottom:0;left:0;pointer-events:none;margin:0';
  document.body.append(status);
  function reportDiary() {
    const buttons = [...document.querySelectorAll('nav[aria-label="Разделы дневника"] button')];
    const visible = buttons.filter(button => {
      const svg = button.querySelector('svg');
      if (!svg || getComputedStyle(svg).visibility !== 'visible') return false;
      const icon = svg.getBoundingClientRect(), box = button.getBoundingClientRect();
      return icon.width >= 16 && icon.height >= 16 && icon.left >= box.left && icon.right <= box.right
        && icon.top >= box.top && icon.bottom <= box.bottom;
    });
    status.textContent = 'QA diary icons ' + visible.length + '/' + buttons.length;
  }
  new MutationObserver(reportDiary).observe(document.getElementById('root'),{childList:true,subtree:true});
  window.addEventListener('resize', reportDiary);
  reportDiary();
}

// Observe trusted input in a newly opened tab without touching it from the test.
if (fixture === 'normal-chat' || fixture === 'diary') {
  // Mark the real control on the test screen. Safari can briefly report accessibility
  // rectangles at half the painted scale after switching back from the launcher.
  const style = document.createElement('style');
  style.textContent = `
    [data-qa-tap-target] {position:relative}
    [data-qa-tap-target]::after {
      content:'';pointer-events:none;position:absolute;z-index:5;left:50%;top:50%;
      width:12px;height:12px;margin:0;transform:translate(-50%,-50%);background:rgb(251,8,207);
      border:0;border-radius:0;opacity:1;
    }
    [data-qa-tap-target="row"]::after {left:33%}
  `;
  document.head.append(style);
  function markTarget() {
    const target = fixture === 'normal-chat'
      ? [...document.querySelectorAll('button.chat-list-row')].find(row => row.textContent.includes('Мария Тестовая'))
      : [...document.querySelectorAll('nav[aria-label="Разделы дневника"] button')].find(tab => tab.textContent === 'Мои расходы');
    if (target) target.dataset.qaTapTarget = fixture === 'diary' ? 'tab' : 'row';
  }
  new MutationObserver(markTarget).observe(document.getElementById('root'), {childList:true,subtree:true});
  markTarget();
  const input = document.createElement('p');
  input.style.cssText = 'position:fixed;bottom:0;left:0;max-width:100%;overflow:hidden;white-space:nowrap;pointer-events:none;margin:0';
  if (fixture === 'diary') input.style.bottom = '1.5rem';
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
