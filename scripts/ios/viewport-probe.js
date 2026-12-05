// Loaded only by the test server on the simulator's loopback address.
const session = performance.timeOrigin;
let previous = '';
let trustedNoteInputs = 0;
let trustedEmailInputs = 0;
document.addEventListener('input', event => {
    if (event.isTrusted && event.target instanceof HTMLInputElement && event.target.name === 'email') {
        trustedEmailInputs++;
        sample();
    }
    if (event.isTrusted && event.target instanceof HTMLTextAreaElement && event.target.name === 'note') {
        trustedNoteInputs++;
        sample();
    }
}, true);
function sample() {
    const form = document.querySelector('.email-screen');
    if (!form || document.hidden) return;
    // Measure the page edge while the fields scroll. Borrow space from the inner
    // padding so the marker leaves every input at its production coordinates.
    if (!form.hasAttribute('data-native-viewport-probe')) {
        const scroller = form.querySelector('.email-scroll');
        const padding = parseFloat(getComputedStyle(scroller).paddingLeft);
        form.setAttribute('aria-label', 'QA registration viewport');
        form.style.boxSizing = 'border-box';
        form.style.borderLeft = '8px solid rgb(17,237,105)';
        scroller.style.paddingLeft = Math.max(0, padding - 8) + 'px';
        form.setAttribute('data-native-viewport-probe', '');
    }
    const rect = form.getBoundingClientRect();
    const view = visualViewport;
    const note = form.querySelector('textarea[name="note"]');
    const noteLength = note?.value.length || 0;
    const complete = note?.value.toLowerCase() === 'draft' && trustedNoteInputs > 0;
    const email = form.querySelector('input[name="email"]');
    const emailComplete = email?.value === 'test@example.test' && trustedEmailInputs > 0;
    const geometry = {session, noteLength, complete, trustedNoteInputs, emailComplete, trustedEmailInputs, focus: document.activeElement.name || '',
        top: view.offsetTop, height: view.height, cssTop: parseFloat(getComputedStyle(form).top),
        formTop: rect.top, formBottom: rect.bottom, docTop: document.documentElement.getBoundingClientRect().top,
        pageTop: view.pageTop, scrollY: window.scrollY};
    const body = JSON.stringify(geometry);
    if (body === previous) return;
    previous = body;
    fetch('/__keyboard_geometry', {method: 'POST', body: JSON.stringify({...geometry, at: performance.now()})}).catch(() => {});
}
setInterval(sample, 200);
sample();
