"""Loopback-only HTTPS fixture for two Android WebView installs. All records are synthetic."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import ssl
import threading


CLIENT = Path(__file__).resolve().parents[2] / "src/client"
MODULES = {"/" + name: CLIENT / name for name in
           ("mobile-settings.js", "request-deadline.js", "chat-push-offer.js", "device-files.js", "api.js", "read-recovery.js",
            "section-diagnostics.js")}
MODULES["/section-codes.js"] = CLIENT.parent / "section-codes.js"

PAGE = br"""<!doctype html><meta charset="utf-8"><title>Android storage check</title>
<p id="result">Checking synthetic data</p><script type="module">
import {initializeMobileSettings, mobileSaveState} from '/mobile-settings.js';
import {rememberPushScope, savedPushScope} from '/chat-push-offer.js';
import {saveLocalFile, readLocalFile} from '/device-files.js';
(async () => {
  const match = /OktaDesk\/(\d+)/.exec(navigator.userAgent);
  const build = match ? Number(match[1]) : 0;
  if (![12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22].includes(build)) throw Error('Expected the pilot WebView');
  await initializeMobileSettings();
  const account = 'synthetic-staff', other = 'synthetic-other-staff', file = 'fixture.pdf';
  const attachment = new Uint8Array([13,54,91,123]);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',attachment)),
    byte => byte.toString(16).padStart(2,'0')).join('');
  const key = 'desk.pilot.retention', marker = 'synthetic-order-4852';
  if (build === 12) {
    // Keep an independent unacknowledged raw WebView write as a diagnostic control.
    localStorage.setItem(key, marker);
    if (!await rememberPushScope(account,'mentions')) throw Error('No durable preference receipt');
  }
  if (build === 12) await saveLocalFile(account,file,new Blob([attachment]),hash);
  const blob = await readLocalFile(account,file,hash);
  const bytes = blob && new Uint8Array(await blob.arrayBuffer());
  const report = {build,
    preference:savedPushScope(account)==='mentions' && savedPushScope(other)===null
      && mobileSaveState(window)==='ready' && localStorage.getItem('okta-chat-push-scope/'+account)===null,
    attachment:JSON.stringify(Array.from(bytes||[]))===JSON.stringify(Array.from(attachment))
      && await readLocalFile(other,file,hash)===null,
    rawLocalStorage:localStorage.getItem(key)===marker};
  const reply=await fetch('/proof',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});
  document.querySelector('#result').textContent=reply.ok?'Recorded':'Failed';
})().catch(() => {document.querySelector('#result').textContent='Failed';});
</script>"""


class Fixture(BaseHTTPRequestHandler):
    def reply(self, status, content=b"", mime="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/":
            self.reply(200, PAGE, "text/html; charset=utf-8")
        elif self.path in MODULES:
            self.reply(200, MODULES[self.path].read_bytes(), "text/javascript; charset=utf-8")
        else:
            self.reply(404)

    def do_POST(self):
        if self.path != "/proof" or self.headers.get("Origin") != "https://localhost:8443":
            return self.reply(403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length < 256:
                return self.reply(400)
            data = json.loads(self.rfile.read(length))
            if data.get("build") not in (12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22):
                return self.reply(400)
            result = {"build": data["build"], "preference": data.get("preference") is True,
                      "attachment": data.get("attachment") is True, "rawLocalStorage": data.get("rawLocalStorage") is True}
        except (ValueError, AttributeError):
            return self.reply(400)
        with self.server.lock, self.server.receipts.open("a", encoding="utf-8") as file:
            file.write(json.dumps(result) + "\n")
        self.reply(200, b"{}")

    def log_message(self, *args):
        pass


def make_server(cert, key, receipts, port):
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    receipts.touch(exist_ok=False)
    server = ThreadingHTTPServer(("127.0.0.1", port), Fixture)
    server.receipts, server.lock = receipts, threading.Lock()
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cert", required=True, type=Path)
    parser.add_argument("--key", required=True, type=Path)
    parser.add_argument("--receipts", required=True, type=Path)
    args = parser.parse_args()
    with make_server(args.cert, args.key, args.receipts, 8443) as server:
        server.serve_forever()
