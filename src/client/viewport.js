import { useLayoutEffect } from 'react';

export function useMobileViewport() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    // CSS viewport units remain independent when WebKit shortens both the fixed
    // containing block and its client/VisualViewport reports after restoring a PWA.
    const installedApple = (window.matchMedia?.('(display-mode:standalone)').matches || window.navigator?.standalone) &&
      window.CSS?.supports('-webkit-touch-callout', 'none');
    const iphone = /iPhone/.test(window.navigator?.userAgent || '') && window.CSS?.supports('-webkit-touch-callout', 'none');
    const appleInput = /iPhone|iPad/.test(window.navigator?.userAgent || '') ||
      (window.navigator?.platform === 'MacIntel' && window.navigator?.maxTouchPoints > 1);
    root.toggleAttribute('data-apple-input', Boolean(appleInput));
    const viewportEdge = installedApple ? document.createElement('div') : null;
    if (viewportEdge) {
      viewportEdge.setAttribute('aria-hidden', 'true');
      viewportEdge.className = 'viewport-edge';
      root.append(viewportEdge);
    }
    let frame = 0, revealFrame = 0, settleTimer = 0, revealField = false;
    let settleUntil = iphone ? performance.now() + 3000 : 0;
    let settlingKeyboard = false, editingField = null;
    let lastWidth = 0, restingHeight = 0, chatKeyboardOpen = false;
    let lastHeight = -1, lastTop = -1, lastBottom = -1, lastLeft = -1, lastVisibleWidth = -1;
    let keyboardAtZoom = false, keyboardOpen = false, focusMayZoom = false, focusZoom = false;

    function measure() {
      frame = 0;
      if (iphone && document.hidden) return;
      const active = document.activeElement;
      const editing = active?.matches('textarea,input:not([type=radio],[type=checkbox],[type=hidden],[type=button],[type=submit]),[contenteditable=true]');
      if (iphone && editing) editingField = active;
      const layoutHeight = Math.round(viewportEdge?.getBoundingClientRect().height || 0) || root.clientHeight || window.innerHeight;
      const visibleHeight = viewport?.height ?? (window.innerHeight || layoutHeight);
      if (visibleHeight <= 0) {
        // Safari may report zero throughout its keyboard animation and omit the final
        // resize event. Keep the last good layout and briefly retry while visible.
        if (!document.hidden && performance.now() < settleUntil) {
          clearTimeout(settleTimer);
          settleTimer = setTimeout(queueMeasurement, 250);
        }
        return;
      }
      const reveal = revealField;
      revealField = false;
      const width = root.clientWidth;
      const scale = viewport?.scale || 1;
      const zoomed = Math.abs(scale - 1) > .02;
      const unscaledHeight = Math.round(visibleHeight * scale);
      if (width !== lastWidth) {
        lastWidth = width;
        restingHeight = unscaledHeight;
        chatKeyboardOpen = false;keyboardOpen=false;
      }
      // A pinch alone makes visualViewport.height smaller without covering the screen.
      // The keyboard also removes space after scaling the height back to screen units.
      const covered = Math.max(restingHeight, layoutHeight) - unscaledHeight;
      const hadZoomKeyboard = keyboardAtZoom;
      keyboardAtZoom = zoomed && covered >= 100 && (editing || hadZoomKeyboard || (iphone && keyboardOpen));
      // Keep focus-induced enlargement accessible even after the keyboard has
      // closed. Pinch zoom already present before focus never enters this mode.
      if (!zoomed) {
        focusZoom = false;
        // WebKit can release focus zoom while the same field remains active.
        // A later enlargement belongs to that now-unscaled editing session.
        if (editing) focusMayZoom = true;
      }
      if (iphone && zoomed && (keyboardAtZoom || keyboardOpen) && focusMayZoom) focusZoom = true;
      if (zoomed && !keyboardAtZoom && !hadZoomKeyboard && !(iphone && keyboardOpen) && !focusZoom) {
        if (settlingKeyboard) retrySettling();
        return;
      }
      const restoring = zoomed && !keyboardAtZoom;
      const keyboard = covered >= 100 && (editing || chatKeyboardOpen || keyboardAtZoom || keyboardOpen || (viewport?.offsetTop||0)>0);
      keyboardOpen=keyboard;
      if (iphone && (keyboard || focusZoom)) {
        settlingKeyboard = true;
        retrySettling();
      } else if (iphone && settlingKeyboard) {
        // Stop after the keyboard and any focus enlargement have both settled.
        settlingKeyboard = false;
        clearTimeout(settleTimer);settleTimer = 0;
      }
      const safeTop = installedApple && !zoomed && !keyboard ? parseFloat(window.getComputedStyle(viewportEdge).paddingTop) || 0 : 0;
      // Legacy installed Apple status-bar mode may reserve the top system band
      // outside the available CSS viewport already. Screen is only corroboration:
      // never use it to extend the app into that inaccessible region.
      const systemInsetReserved = !zoomed && !keyboard && safeTop > 0 &&
        window.screen.width < window.screen.height && Math.abs(window.screen.width - width) <= 1 &&
        Math.abs(window.screen.height - layoutHeight - safeTop) <= 1;
      root.toggleAttribute('data-system-inset-reserved', Boolean(systemInsetReserved));
      root.toggleAttribute('data-viewport-pan', Boolean(keyboard));
      // Only focus enlargement during an iPhone keyboard session follows both axes. Ordinary
      // reading/photo pinch zoom retains the layout viewport and native panning.
      const visualKeyboard = iphone && zoomed && (keyboard || focusZoom);
      root.toggleAttribute('data-viewport-focus-zoom', Boolean(visualKeyboard));
      const height = keyboard ? (restoring ? unscaledHeight : Math.floor(visibleHeight)) : (focusZoom ? Math.floor(visibleHeight) : layoutHeight);
      const top = keyboard && !restoring ? Math.max(0, Math.round(viewport?.offsetTop || 0)) : 0;
      const bottom = Math.max(0, layoutHeight - top - height);
      // Reject stale orientation reports before using their horizontal pan.
      const expectedWidth = Math.min(width, width / scale);
      const reportedWidth = viewport?.width;
      const validWidth = Number.isFinite(reportedWidth) && reportedWidth > 0 && Math.abs(reportedWidth - expectedWidth) <= 2;
      const visibleWidth = visualKeyboard ? (validWidth ? Math.min(width, reportedWidth) : expectedWidth) : width;
      root.toggleAttribute('data-viewport-focus-narrow', Boolean(visualKeyboard && visibleWidth <= 365));
      root.toggleAttribute('data-viewport-focus-tight', Boolean(visualKeyboard && visibleWidth <= 340));
      const reportedLeft = viewport?.offsetLeft || 0;
      const left = visualKeyboard && validWidth && Number.isFinite(reportedLeft) &&
        reportedLeft >= 0 && reportedLeft <= width - visibleWidth + 1 ? Math.min(reportedLeft, width - visibleWidth) : 0;
      // Safari can leave the document panned after dismissing the keyboard even
      // though VisualViewport has returned to zero. The form scrolls internally.
      if (!zoomed && !editing && (viewport?.offsetTop||0) === 0 && covered < 100 && window.scrollY > 0 && document.querySelector('.email-screen')) {
        window.scrollTo(window.scrollX, 0);
      }
      const editingChat = active?.matches('.chat-tools input,.direct-tools input,.chat-search-row input,.composer textarea');
      chatKeyboardOpen = height < 470 && (editingChat || chatKeyboardOpen) && covered >= 100;
      if (!zoomed && !editing && !chatKeyboardOpen) restingHeight = height;
      root.toggleAttribute('data-chat-keyboard', Boolean(chatKeyboardOpen));
      root.toggleAttribute('data-compact-viewport', height < 470);
      if (height !== lastHeight) root.style.setProperty('--visible-height', height + 'px');
      if (top !== lastTop) root.style.setProperty('--visible-top', top + 'px');
      if (bottom !== lastBottom) root.style.setProperty('--covered-bottom', bottom + 'px');
      if (left !== lastLeft) root.style.setProperty('--visible-left', left + 'px');
      if (visibleWidth !== lastVisibleWidth) root.style.setProperty('--visible-width', visibleWidth + 'px');
      lastLeft = left; lastVisibleWidth = visibleWidth;
      const resized = lastHeight !== height;
      lastHeight = height; lastTop = top; lastBottom = bottom;

      const keyboardChanged = zoomed ? keyboardAtZoom && !hadZoomKeyboard : resized;
      if ((reveal || keyboardChanged) && !revealFrame && editing) {
        // WebKit commits its keyboard pan after the resize frame.
        revealFrame = requestAnimationFrame(keepFieldVisible);
      }
    }

    function keepFieldVisible() {
      revealFrame = 0;
      const active = document.activeElement;
      if (!active?.matches('textarea,input:not([type=radio],[type=checkbox],[type=hidden]),[contenteditable=true]')) return;
      const panel = active.closest('.dialog,.email-scroll,.format-welcome,.main-content,.fest-team-page');
      if (!panel || panel.scrollHeight <= panel.clientHeight) return;
      const field = active.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      // Mobile Safari can report client rects relative to the panned screen.
      // Measure the panel and its outer frame in the same coordinate system.
      const shell = panel.closest('.scrim,.app-shell,.email-screen,.format-welcome,.fest-team-page');
      const screenTop = shell && shell !== panel ? shell.getBoundingClientRect().top : bounds.top;
      const start = Math.max(bounds.top, screenTop) + 8;
      const end = Math.min(bounds.bottom, screenTop + lastHeight) - 8;
      if (field.top < start) panel.scrollTop += field.top - start;
      else if (field.bottom > end) panel.scrollTop += field.bottom - end;
    }

    function queueMeasurement() {
      if (!frame) frame = requestAnimationFrame(measure);
    }

    function retrySettling() {
      const remaining = settleUntil - performance.now();
      if (!iphone || document.hidden || remaining <= 0) return;
      // A positive but stale VisualViewport height can outlive the 450ms read.
      // Reads never renew the budget or force the keyboard state to clear.
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {settleTimer = 0;queueMeasurement();}, Math.min(250, remaining));
    }

    function schedule(event) {
      if (iphone && document.hidden) {
        clearTimeout(settleTimer);settleTimer = 0;settleUntil = 0;
        cancelAnimationFrame(frame);frame = 0;
        cancelAnimationFrame(revealFrame);revealFrame = 0;
        return;
      }
      if (event.type === 'focusin') {
        revealField = true;
        focusMayZoom = Math.abs((viewport?.scale || 1) - 1) <= .02;
      }
      if (event.type !== 'scroll') {
        // Safari can finish its keyboard animation after the last resize notification.
        // Start a finite settling window; ordinary scrolling never renews it.
        settleUntil = performance.now() + 3000;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(queueMeasurement, 450);
      }
      queueMeasurement();
    }
    // Removing a focused field need not emit focusout in WebKit. Observe only
    // its disconnection, not every content update, to start one fresh budget.
    const formChanges = iphone && window.MutationObserver ? new window.MutationObserver(() => {
      if (editingField && !editingField.isConnected) {
        editingField = null;
        schedule({type:'fieldremoved'});
      }
    }) : null;
    if (formChanges) formChanges.observe(document.body, {childList:true,subtree:true});
    measure();
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    window.addEventListener('pageshow', schedule);
    window.addEventListener('orientationchange', schedule);
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      formChanges?.disconnect();
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pageshow', schedule);
      window.removeEventListener('orientationchange', schedule);
      document.removeEventListener('visibilitychange', schedule);
      viewportEdge?.remove();
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      clearTimeout(settleTimer);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(revealFrame);
      for (const name of ['--visible-height', '--visible-top', '--covered-bottom', '--visible-left', '--visible-width']) root.style.removeProperty(name);
      root.removeAttribute('data-apple-input');
      root.removeAttribute('data-viewport-focus-zoom');
      root.removeAttribute('data-viewport-focus-narrow');
      root.removeAttribute('data-viewport-focus-tight');
      root.removeAttribute('data-viewport-pan');
      root.removeAttribute('data-system-inset-reserved');
      root.removeAttribute('data-compact-viewport');
      root.removeAttribute('data-chat-keyboard');
    };
  }, []);
}
