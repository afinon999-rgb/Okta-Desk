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
    const ipadBrowser = appleInput && !installedApple && !/iPhone/.test(window.navigator?.userAgent || '');
    const inRegistrationNote = () => document.activeElement?.matches('.email-screen textarea[name="note"]');
    const viewportEdge = installedApple ? document.createElement('div') : null;
    if (viewportEdge) {
      viewportEdge.setAttribute('aria-hidden', 'true');
      viewportEdge.className = 'viewport-edge';
      root.append(viewportEdge);
    }
    let frame = 0, revealFrame = 0, settleTimer = 0, revealField = false;
    let settleUntil = iphone ? performance.now() + 3000 : 0;
    let settlingKeyboard = false, editingField = null, fieldRemoved = false;
    let rotating = false, focusEndedUntil = 0, followDismissal = false;
    let lastWidth = 0, restingHeight = 0, chatKeyboardOpen = false;
    let lastHeight = -1, lastTop = -1, lastBottom = -1, lastLeft = -1, lastVisibleWidth = -1;
    let keyboardAtZoom = false, keyboardOpen = false, focusMayZoom = false, focusZoom = false;

    const isZoomed = scale => Math.abs(scale - 1) > .02 || (iphone && root.clientWidth * (1 - 1 / scale) > 1);

    const rendered = field => field.isConnected !== false && field.getClientRects?.().length !== 0;
    const textField = field => field?.matches('textarea,input,[contenteditable=true]') &&
      !field.readOnly && !field.disabled && field.inputMode !== 'none' &&
      (!field.type || /^(text|search|email|password|url|tel|number|textarea)$/.test(field.type)) &&
      (!iphone || rendered(field));

    function measure() {
      frame = 0;
      if (iphone && document.hidden) return;
      const active = document.activeElement;
      const editing = textField(active);
      if (iphone && editing) {
        editingField = active;
        fieldRemoved = false;
      } else if (editingField && !rendered(editingField)) {
        editingField = null;
        fieldRemoved = true;
      }
      const layoutHeight = Math.round(viewportEdge?.getBoundingClientRect().height || 0) || root.clientHeight || window.innerHeight;
      const visibleHeight = viewport?.height ?? (window.innerHeight || layoutHeight);
      if (visibleHeight <= 0) {
        // Safari may report zero throughout its keyboard animation and omit the final
        // resize event. Keep the last good layout and briefly retry while visible.
        if (!document.hidden && performance.now() < settlingDeadline()) {
          clearTimeout(settleTimer);
          settleTimer = setTimeout(queueMeasurement, 250);
        }
        return;
      }
      const reveal = revealField;
      revealField = false;
      const width = root.clientWidth;
      const reportedWidth = viewport?.width;
      const rawScale = viewport?.scale || 1;
      // Safari can return the full axes before scale, or return scale
      // before width. A real zoom cannot expose more than the CSS height.
      const nativeAxes = iphone && Math.abs(reportedWidth - width) <= 2 && visibleHeight >= layoutHeight - 2;
      const reportedScale = nativeAxes && rawScale > 1 ? 1 : rawScale;
      const expectedWidth = Math.min(width, width / reportedScale);
      const validWidth = Number.isFinite(reportedWidth) && reportedWidth > 0 && Math.abs(reportedWidth - expectedWidth) <= 2;
      if (width !== lastWidth && lastWidth) rotating = true;
      if (validWidth) rotating = false;
      // WebKit can deliver width before scale. Only infer enlargement while
      // editing at native scale, never from a previous orientation's width.
      const widthFirst = iphone && editing && focusMayZoom && !rotating && reportedScale === 1 &&
        reportedWidth >= width / 2 && reportedWidth < width - 2 && visibleHeight * width / reportedWidth <= layoutHeight + 2;
      const scale = widthFirst ? width / reportedWidth : reportedScale;
      const zoomed = isZoomed(scale);
      const unscaledHeight = Math.round(visibleHeight * scale);
      if (width !== lastWidth) {
        lastWidth = width;
        restingHeight = unscaledHeight;
        chatKeyboardOpen = false;keyboardOpen=false;
      }
      // A pinch alone makes visualViewport.height smaller without covering the screen.
      // The keyboard also removes space after scaling the height back to screen units.
      // A route change may remove the editor or just hide its ancestor.
      // Ignore the old keyboard only on a real destination, never for a
      // transient blur, an open picker or a second visible editor.
      const editorGone = fieldRemoved && !editing && document.querySelector('.app-shell,.email-screen,.fest-home,.fest-team-page') &&
        !document.querySelector('.scrim,dialog[open]');
      const missingHeight = Math.max(restingHeight, layoutHeight) - unscaledHeight;
      const staleKeyboard = editorGone && missingHeight >= 100;
      const covered = staleKeyboard ? 0 : missingHeight;
      const hadZoomKeyboard = keyboardAtZoom;
      keyboardAtZoom = zoomed && covered >= 100 && (editing || hadZoomKeyboard || (iphone && keyboardOpen));
      // Keep focus-induced enlargement accessible even after the keyboard has
      // closed. Pinch zoom already present before focus never enters this mode.
      if (!zoomed) {
        if (focusZoom && !keyboardOpen) focusEndedUntil = 0;
        focusZoom = false;
        // WebKit can release focus zoom while the same field remains active.
        // A later enlargement belongs to that now-unscaled editing session.
        if (editing) focusMayZoom = true;
      }
      // Focus enlargement and keyboard coverage need not arrive together.
      // Keep only a brief association after dismissal, independent of scroll
      // and resize events, so subsequent reading zoom stays native.
      if (iphone && keyboardOpen && covered < 100 && focusMayZoom) focusEndedUntil = performance.now() + 1000;
      if (iphone && zoomed && focusMayZoom && (editing || keyboardOpen || performance.now() < focusEndedUntil)) focusZoom = true;
      if (zoomed && !keyboardAtZoom && !hadZoomKeyboard && !(iphone && keyboardOpen) && !focusZoom) {
        if (settlingKeyboard) retrySettling();
        return;
      }
      const restoring = zoomed && !keyboardAtZoom;
      const keyboard = covered >= 100 && (editing || chatKeyboardOpen || keyboardAtZoom || keyboardOpen || (!iphone && (viewport?.offsetTop||0)>0));
      keyboardOpen=keyboard;
      if (iphone && (keyboard || focusZoom)) {
        // A tall viewport can still have a real keyboard. Losing the editor
        // or leaving zoom needs the same finite tail, regardless of height.
        if (!editing || hadZoomKeyboard) followDismissal = true;
        settlingKeyboard = true;
        retrySettling();
      } else if (iphone && settlingKeyboard) {
        // Stop after the keyboard and any focus enlargement have both settled.
        settlingKeyboard = false;
        followDismissal = false;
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
      // A stale keyboard report can coexist with genuine focus enlargement.
      // Keep that scale, but compute the destination height from its own CSS edge.
      const focusHeight = staleKeyboard ? layoutHeight / Math.max(1, scale) : visibleHeight;
      const height = keyboard ? (restoring ? unscaledHeight : Math.floor(visibleHeight)) : (focusZoom ? Math.floor(focusHeight) : layoutHeight);
      // During focus zoom WebKit can pan vertically even without a keyboard.
      // Discard the previous keyboard's Y instead of snapping it to the edge.
      const pan = Math.max(0, Math.round(viewport?.offsetTop || 0));
      const maxPan = Math.max(0, layoutHeight - height);
      const top = keyboard && !restoring ? (iphone ? Math.min(pan, maxPan) : pan) :
        focusZoom && !editorGone && !rotating && pan <= maxPan ? pan : 0;
      const bottom = Math.max(0, layoutHeight - top - height);
      // A stale width on this orientation does not invalidate a bounded X
      // offset. While rotating, wait for a matching width before using X.
      const visibleWidth = visualKeyboard ? (validWidth || widthFirst ? Math.min(width, reportedWidth) : expectedWidth) : width;
      root.toggleAttribute('data-viewport-focus-narrow', Boolean(visualKeyboard && visibleWidth <= 365));
      root.toggleAttribute('data-viewport-focus-tight', Boolean(visualKeyboard && visibleWidth <= 340));
      const compactChat = visualKeyboard && visibleWidth < 303;
      root.toggleAttribute('data-short-chat', Boolean(visualKeyboard && visibleWidth >= 303 && height < 160));
      root.toggleAttribute('data-zoom-chat', compactChat);
      root.toggleAttribute('data-zoom-chat-stack', compactChat && (visibleWidth < 242 || height < 190));
      const reportedLeft = viewport?.offsetLeft || 0;
      const left = visualKeyboard && !rotating && Number.isFinite(reportedLeft) &&
        reportedLeft >= 0 && reportedLeft <= width - visibleWidth + 1 ? Math.min(reportedLeft, width - visibleWidth) : 0;
      // Safari can leave the document panned after dismissing the keyboard even
      // though VisualViewport has returned to zero. The form scrolls internally.
      if (!zoomed && !editing && (viewport?.offsetTop||0) === 0 && covered < 100 && window.scrollY > 0 && document.querySelector('.email-screen')) {
        window.scrollTo(window.scrollX, 0);
      }
      // On iPad the root can scroll past the keyboard's maximum pan while
      // Safari reveals the registration note. Keep the keyboard pan itself.
      // Hardware keyboard or keyboard dismissed with the note still focused:
      // require the full viewport and the same measured clipping before moving.
      if (ipadBrowser && editing && !zoomed && !document.hidden &&
          (keyboard ? top > 0 && Math.abs(top - maxPan) <= 2 : pan === 0 && Math.abs(visibleHeight - layoutHeight) <= 2) &&
          window.scrollY > top + 2 && inRegistrationNote()) {
        const form = active.closest('.email-screen').getBoundingClientRect();
        if (form.top < -2 && Math.abs(form.top + window.scrollY - top) <= 2 && Math.abs(form.height - height) <= 2) {
          window.scrollTo(window.scrollX, top);
        }
      }
      const editingChat = editing && active?.matches('.chat-tools input,.direct-tools input,.chat-search-row input,.composer textarea');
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
      if (!textField(active)) return;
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

    function settlingDeadline() {
      return settleUntil + (focusZoom || chatKeyboardOpen || followDismissal ? 1500 : 0);
    }

    function retrySettling() {
      const remaining = settlingDeadline() - performance.now();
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
        if (textField(document.activeElement)) {
          followDismissal = false;
          focusMayZoom = focusZoom || !isZoomed(viewport?.scale || 1);
          focusEndedUntil = 0;
        }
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
    // WebKit can skip focusout on removal. An ancestor class can also
    // hide the search field in-place. Check layout in the next frame and
    // never renew the settling budget just because a class changed.
    const formChanges = iphone && window.MutationObserver ? new window.MutationObserver(records => {
      if (!editingField) return;
      if (!editingField.isConnected) schedule({type:'fieldremoved'});
      else if (records.some(record => record.type === 'attributes' && record.target.contains(editingField))) queueMeasurement();
    }) : null;
    if (formChanges) formChanges.observe(document.body, {childList:true,subtree:true,attributeFilter:['class','hidden']});
    measure();
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    // The second pan can arrive with no VisualViewport change.
    const notePan = () => {
      if (document.hidden || !window.scrollY) return;
      if (inRegistrationNote() || (!textField(document.activeElement) && document.querySelector('.email-screen'))) queueMeasurement();
    };
    if (ipadBrowser) window.addEventListener('scroll', notePan);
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
      if (ipadBrowser) window.removeEventListener('scroll', notePan);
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
      root.removeAttribute('data-short-chat');
      root.removeAttribute('data-zoom-chat');
      root.removeAttribute('data-zoom-chat-stack');
      root.removeAttribute('data-chat-keyboard');
    };
  }, []);
}
