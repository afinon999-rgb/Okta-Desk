// The simulator reads this label without touching the page before the native back gesture.
const marker = document.createElement('p');
marker.style.cssText = 'position:fixed;top:4rem;left:1rem;max-width:calc(100% - 2rem);overflow-wrap:anywhere;z-index:9999;background:white;color:black;pointer-events:none';
document.body.append(marker);
function reportRoute() {
  marker.textContent = 'QA route ' + location.hash;
}
window.addEventListener('hashchange', reportRoute);
window.addEventListener('popstate', reportRoute);
// A cold notification creates the list with replaceState in the async entry.
// It emits no hashchange. Read the actual address once entry scripts are done
// and on a back/forward-cache restore, which may have no popstate either.
window.addEventListener('pageshow', reportRoute);
if (document.readyState === 'complete') reportRoute();
else window.addEventListener('load', reportRoute, {once:true});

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
  const targetMark = document.createElement('span');
  targetMark.setAttribute('aria-hidden', 'true');
  targetMark.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;width:24px;height:12px;transform:translate(-50%,-50%);background:linear-gradient(to right,#fb08cf 50%,#09ebb4 50%)';
  document.body.append(targetMark);
  const targetStatus = document.createElement('p');
  targetStatus.style.cssText = 'position:fixed;top:0;left:0;font:8px sans-serif;pointer-events:none;margin:0';
  document.body.append(targetStatus);
  const isChat = fixture === 'normal-chat';
  const selector = isChat ? 'button.chat-list-row' : 'nav[aria-label="Разделы дневника"] button';
  function markTarget() {
    // The target may move after the notification banner or the chat chunk arrives.
    // Paint in the document overlay so a button's platform appearance cannot hide the mark.
    let diagnostic = 'missing';
    for (const button of document.querySelectorAll(selector)) {
      if (isChat ? !button.textContent.includes('Мария Тестовая') : button.textContent !== 'Мои расходы') continue;
      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const x = rect.left + rect.width * (isChat ? 1/3 : 1/2), y = rect.top + rect.height/2;
      const underneath = document.elementFromPoint(x,y);
      diagnostic = [Math.round(x), Math.round(y), underneath?.tagName ?? 'outside'].join(' ');
      if (!button.contains(underneath)) continue;
      targetMark.style.left = x+'px';
      targetMark.style.top = y+'px';
      targetMark.style.visibility = 'visible';
      targetStatus.textContent = 'QA target visible ' + diagnostic;
      return;
    }
    targetMark.style.visibility = 'hidden';
    targetStatus.textContent = 'QA target unavailable ' + diagnostic;
  }
  new MutationObserver(markTarget).observe(document.getElementById('root'), {childList:true,subtree:true});
  new ResizeObserver(markTarget).observe(document.getElementById('root'));
  window.addEventListener('scroll', markTarget, true);
  window.addEventListener('resize', markTarget);
  document.fonts.ready.then(markTarget);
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

if (fixture === 'video') {
  const decoded = document.createElement('p');
  decoded.style.cssText = 'position:fixed;bottom:0;left:2px;pointer-events:none';
  document.body.append(decoded);
  // The simulator has no physical camera. Deliver a real H.264/AAC movie only
  // when the app actually opens the front-facing system camera input. Safari
  // still reads the file, the real backend stores it, and the recipient plays it.
  document.addEventListener('click', async event => {
    const input = event.target;
    if (!input.matches?.('input[type="file"][capture="user"][accept="video/*"]')) return;
    event.preventDefault();
    const response = await fetch('/__qa_camera_movie.mp4');
    if (!response.ok) throw Error('Missing local camera movie');
    const files = new DataTransfer();
    files.items.add(new File([await response.blob()], 'camera.mp4', {type:'video/mp4'}));
    input.files = files.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
  }, true);
  const playedSources = new Set();
  document.addEventListener('playing', event => {
    const video = event.target;
    if (video.matches?.('.video-toggle video') && video.videoWidth > 0 && video.videoHeight > 0 && video.currentSrc) {
      playedSources.add(video.currentSrc);
      decoded.textContent = playedSources.size > 1 ? 'QA decoded recorded video' : 'QA decoded video';
    }
  }, true);
}
