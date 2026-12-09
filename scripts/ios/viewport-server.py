"""Serve only the local test client and compare its form with Safari's actual viewport."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import sys
from threading import Condition


def serve(directory, report):
    changed = Condition()
    latest = {}
    presses = []

    class Server(ThreadingHTTPServer):
        # Safari can request the script modules, styles and fonts together on a cold tab.
        request_queue_size = 64

    class Handler(SimpleHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):
            hold = re.fullmatch(r"/__longpress_ready\?after=(\d{10,16})", self.path)
            if hold:
                after = int(hold[1])

                def hold_arrived():
                    return any(row.get("type") == "hold" and row.get("session", 0) + row.get("at", 0) >= after
                               and row.get("trusted") and row.get("heading") and row.get("coarse")
                               and row.get("duration", 0) >= 650 and not row.get("prevented") for row in presses)

                with changed:
                    ready = changed.wait_for(hold_arrived, timeout=20)
                self.send_response(204 if ready else 408)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            query = re.fullmatch(r"/__input_ready\?field=(email|note)&after=(\d{10,16})", self.path)
            if not query:
                return super().do_GET()
            field, after = query[1], int(query[2])

            def input_arrived():
                if latest.get("focus") != field or latest["session"] + latest["at"] < after:
                    return False
                if field == "email":
                    return latest["emailComplete"] and latest["trustedEmailInputs"] > 0
                return latest["complete"] and latest["noteLength"] == 5 and latest["trustedNoteInputs"] > 0

            with changed:
                ready = changed.wait_for(input_arrived, timeout=85)
            self.send_response(204 if ready else 408)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_POST(self):
            if self.path == "/__longpress":
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size < 1000:
                    self.send_error(400)
                    return
                data = json.loads(self.rfile.read(size))
                with changed:
                    presses.append(data)
                    del presses[:-20]
                    changed.notify_all()
                self.send_response(204)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if self.path != "/__keyboard_geometry":
                self.send_error(404)
                return
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size < 1400:
                self.send_error(400)
                return
            data = json.loads(self.rfile.read(size))
            with changed:
                with report.open("a") as out:
                    out.write(json.dumps(data) + "\n")
                if (data["session"], data["at"]) >= (latest.get("session", 0), latest.get("at", 0)):
                    latest.update(data)
                    changed.notify_all()
            self.send_response(204)
            self.end_headers()

    with Server(("127.0.0.1", 4865), partial(Handler, directory=directory)) as server:
        server.serve_forever()


def verify(report, native_log):
    captures = [(phase, float(height), int(timestamp)) for phase, height, timestamp in re.findall(
        r"OKTA_PAINT (email|note|closed) top=[\d.]+ height=([\d.]+) at=(\d+)\b", native_log.read_text())]
    assert [phase for phase, _, _ in captures] == ["email", "note", "closed"], "Missing or repeated native screenshots"
    assert captures[0][2] < captures[1][2] < captures[2][2], "Screenshots out of order"
    rows = [json.loads(line) for line in report.read_text().splitlines()]
    # In the simulator Date and performance.timeOrigin use the same epoch in milliseconds.
    sessions = [row["session"] for row in rows if row["session"] + row["at"] <= captures[0][2] and row["height"] > 0]
    assert sessions, "Missing registration viewport at the email screenshot"
    session = max(sessions)
    rows = sorted((row for row in rows if row["session"] == session and row["height"] > 0),
                  key=lambda row: row["at"])
    original = rows[0]["height"]
    for phase, painted_height, captured_at in captures:
        # The browser reports each change once. A later test can resize this tab after
        # the keyboard test has ended; its geometry belongs to a different screenshot.
        row = next(row for row in reversed(rows) if session + row["at"] <= captured_at)
        print("OKTA_VIEWPORT", phase, captured_at, painted_height, row, flush=True)
        if phase != "closed":
            assert row["focus"] == phase, f"Unexpected focus at {phase} screenshot"
            assert row["height"] < original - 90, f"Keyboard did not open for {phase}"
        assert row["emailComplete"] and row["trustedEmailInputs"] > 0, "The email did not survive the field switch"
        if phase in ("note", "closed"):
            assert row["complete"] and row["noteLength"] == 5 and row["trustedNoteInputs"] > 0, "The typed draft was lost"
        if phase == "note":
            note_height = row["height"]
        if phase == "closed":
            assert session + row["at"] > captures[1][2], "Missing viewport change after note screenshot"
            assert row["height"] > note_height + 90, "Keyboard did not close"
        assert abs(row["top"] - row["cssTop"]) <= 2, f"Form top clipped at {phase} screenshot"
        assert abs(row["height"] - (row["formBottom"] - row["formTop"])) <= 2, f"Form height clipped at {phase} screenshot"
        assert abs(row["height"] - painted_height) <= 3, f"Paint differs from viewport at {phase} screenshot"


if __name__ == "__main__":
    if sys.argv[1] == "serve":
        serve(sys.argv[2], Path(sys.argv[3]))
    elif sys.argv[1] == "verify":
        verify(Path(sys.argv[2]), Path(sys.argv[3]))
