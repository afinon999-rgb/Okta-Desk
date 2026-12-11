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
  // Keep the native MediaRecorder, preview and network code. Supply synthetic camera and audio tracks
  // only on this loopback fixture so an iOS simulator can encode a real recording without a camera.
  const trace = value => {
    if (location.origin === 'http://127.0.0.1:4869') fetch('/__video_qa_event?detail='+encodeURIComponent(value)).catch(()=>{});
  };
  if (window.MediaRecorder) {
    const Native = window.MediaRecorder;
    const start = Native.prototype.start;
    Native.prototype.start = function(...args) {
      try { const result = start.apply(this,args); trace('started '+this.mimeType); return result; }
      catch (err) { trace('start '+err.name+' '+err.message); throw err; }
    };
    window.MediaRecorder = new Proxy(Native,{construct(target,args){
      try { const recorder = new target(...args); trace('constructed '+recorder.mimeType); return recorder; }
      catch (err) { trace('constructor '+args[1]?.mimeType+' '+err.name+' '+err.message); throw err; }
    }});
  }
  if (navigator.mediaDevices?.getUserMedia && window.MediaRecorder) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: async () => {
    let stage='canvas';
    try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const brush = canvas.getContext('2d');
    stage='audio context';
    const audio = new AudioContext();
    const destination = audio.createMediaStreamDestination(), tone = audio.createOscillator(), gain = audio.createGain();
    gain.gain.value = 0.05;
    tone.connect(gain);gain.connect(destination);tone.start();stage='resume audio';await audio.resume();stage='canvas stream';
    const stream = canvas.captureStream(12), camera = stream.getVideoTracks()[0];
    stream.addTrack(destination.stream.getAudioTracks()[0]);
    let frame = 0;
    const draw = setInterval(() => {
      if (camera.readyState === 'ended') {
        clearInterval(draw);tone.stop();audio.close().catch(()=>{});return;
      }
      brush.fillStyle = frame++ % 2 ? '#237aa1' : '#68852f';brush.fillRect(0,0,96,96);
      // Safari exposes the active modal to XCTest. Mark its actual playing preview when it
      // has decoded frames from this stream, without adding an element behind the modal.
      const preview = document.querySelector('.video-recorder video.live-video');
      if (frame >= 12 && preview?.srcObject === stream && preview.videoWidth && preview.videoHeight
          && !preview.paused && preview.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
          && preview.getAttribute('aria-label') !== 'QA live camera received frames') {
        preview.setAttribute('aria-label', 'QA live camera received frames');
      }
    }, 80);
    trace('stream: '+stream.getTracks().map(t=>t.kind+' '+t.readyState).join(',')+' '+document.visibilityState);
    return stream;
    } catch (err) { trace('stream '+stage+' '+err.name+' '+err.message); throw err; }
  }});
  const playedSources = new Set();
  document.addEventListener('playing', event => {
    const video = event.target;
    if (video.matches?.('.video-toggle video') && video.videoWidth > 0 && video.videoHeight > 0 && video.currentSrc) {
      playedSources.add(video.currentSrc);
      decoded.textContent = playedSources.size > 1 ? 'QA decoded recorded video' : 'QA decoded video';
    }
  }, true);
}
