"""Loopback-only HTTPS fixture for two Android WebView installs. All records are synthetic."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import ssl
import threading


PAGE = br"""<!doctype html><meta charset="utf-8"><title>Android storage check</title>
<p id="result">Checking synthetic data</p><script>
(async () => {
  const match = /OktaDesk\/(\d+)/.exec(navigator.userAgent);
  const build = match ? Number(match[1]) : 0;
  if (build !== 12 && build !== 13) throw Error('Expected the pilot WebView');
  const key = 'desk.pilot.retention', marker = 'synthetic-order-4852';
  const attachment = [13, 54, 91, 123];
  if (build === 12) localStorage.setItem(key, marker);
  const db = await new Promise((ok, fail) => {
    const r = indexedDB.open('desk-pilot-fixture', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
  });
  if (build === 12) await new Promise((ok, fail) => {
    const tx = db.transaction('files','readwrite');
    tx.objectStore('files').put(new Uint8Array(attachment), 'synthetic.pdf');
    tx.oncomplete = ok; tx.onabort = () => fail(tx.error);
  });
  const bytes = await new Promise((ok, fail) => {
    const r = db.transaction('files').objectStore('files').get('synthetic.pdf');
    r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
  });
  db.close();
  const report = {build, preference:localStorage.getItem(key) === marker,
      attachment:JSON.stringify(Array.from(bytes || [])) === JSON.stringify(attachment)};
  const reply = await fetch('/proof',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});
  document.querySelector('#result').textContent = reply.ok ? 'Recorded' : 'Failed';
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
            if data.get("build") not in (12, 13):
                return self.reply(400)
            result = {"build": data["build"], "preference": data.get("preference") is True,
                      "attachment": data.get("attachment") is True}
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
