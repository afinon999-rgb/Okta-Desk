// Loaded only by the test server on the simulator's loopback address.
const session = performance.timeOrigin;
let previous = '';
let trustedNoteInputs = 0;
document.addEventListener('input', event => {
    if (event.isTrusted && event.target instanceof HTMLTextAreaElement && event.target.name === 'note') {
        trustedNoteInputs++;
        sample();
    }
}, true);
function sample() {
    const form = document.querySelector('.email-screen');
    if (!form || document.hidden) return;
    // Paint an eight-pixel stripe inside the scroll surface. XCTest reads the
    // visible part from a native screenshot, independently of DOM coordinates.
    if (!form.style.boxShadow) form.style.boxShadow = 'inset 8px 0 rgb(17,237,105)';
    const rect = form.getBoundingClientRect();
    const view = visualViewport;
    const note = form.querySelector('textarea[name="note"]');
    const noteLength = note?.value.length || 0;
    const complete = note?.value.toLowerCase() === 'draft' && trustedNoteInputs > 0;
    const geometry = {session, noteLength, complete, trustedNoteInputs, focus: document.activeElement.name || '',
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
