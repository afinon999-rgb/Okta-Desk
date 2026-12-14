import { createInterface } from "node:readline";
import {roles, skipStage, acceptedSHA} from "./protocol.mjs";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdir, chmod, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
process.umask(0o077);
const root = process.env.OWNER_AI_STATE, socket = process.env.OWNER_AI_SOCKET;
if (!root || !socket || !path.isAbsolute(root) || !path.isAbsolute(socket)) throw Error("Absolute private paths required");
await mkdir(root, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(root, "team.sqlite"));
db.exec("CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,prompt TEXT NOT NULL,status TEXT NOT NULL,stage INTEGER NOT NULL DEFAULT 0,result TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',events TEXT NOT NULL DEFAULT '[]',generation INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,lease INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS pairing(id INTEGER PRIMARY KEY CHECK(id=1),code TEXT,expires INTEGER,token TEXT)");
if (!db.prepare("PRAGMA table_info(pairing)").all().some(column => column.name === 'last_seen')) db.exec("ALTER TABLE pairing ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0");
db.exec("CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status); CREATE INDEX IF NOT EXISTS jobs_active ON jobs(status) WHERE status NOT IN ('completed','stopped'); CREATE TABLE IF NOT EXISTS queue_control(id INTEGER PRIMARY KEY CHECK(id=1),paused INTEGER NOT NULL DEFAULT 0,reason TEXT NOT NULL DEFAULT ''); INSERT OR IGNORE INTO queue_control(id) VALUES(1)");
if (!db.prepare('PRAGMA table_info(jobs)').all().some(column=>column.name==='reserved_stage')) db.exec('ALTER TABLE jobs ADD COLUMN reserved_stage INTEGER NOT NULL DEFAULT -1');
function refreshLeases() {
  const expired = db.prepare("UPDATE jobs SET status='paused',generation=generation+1,lease=0,error='Связь прервалась. Этап не повторяется автоматически; нажмите Продолжить.' WHERE status='running' AND lease<?").run(Date.now());
  if (expired.changes) db.prepare("UPDATE queue_control SET paused=1,reason=? WHERE id=1").run("Связь с исполнителем прервалась. Очередь приостановлена: повтор этапа требует явного разрешения владельца.");
}
function snapshot(query = {}) {
  refreshLeases();
  const pair = db.prepare('SELECT * FROM pairing WHERE id=1').get();
  const active = query.filter === 'active';
  const filter = active ? " AND status NOT IN ('completed','stopped')" : '';
  const number = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : 0;
  const anchor = number(query.anchor) || db.prepare('SELECT coalesce(max(rowid),0) AS n FROM jobs').get().n;
  const cursor = number(query.cursor);
  const newer = query.direction === 'newer';
  let jobs = db.prepare(`SELECT rowid AS seq,id,substr(prompt,1,160) AS prompt,status,stage,generation,created FROM jobs WHERE rowid<=? ${filter} ${cursor ? (newer ? 'AND rowid>?' : 'AND rowid<?') : ''} ORDER BY rowid ${cursor && newer ? 'ASC' : 'DESC'} LIMIT 20`).all(...(cursor ? [anchor,cursor] : [anchor]));
  if (cursor && newer) jobs.reverse();
  const first = jobs[0]?.seq, last = jobs.at(-1)?.seq;
  const exists = (op, seq) => seq && db.prepare(`SELECT 1 FROM jobs WHERE rowid<=? AND rowid${op}? ${filter} LIMIT 1`).get(anchor,seq);
  const selectedId = typeof query.selected === 'string' && query.selected ? query.selected : jobs[0]?.id;
  const selected = selectedId ? db.prepare('SELECT rowid AS seq,* FROM jobs WHERE id=?').get(selectedId) : null;
  if (selected) selected.events = JSON.parse(selected.events);
  const counts = {all:db.prepare('SELECT count(*) AS n FROM jobs').get().n,active:db.prepare("SELECT count(*) AS n FROM jobs WHERE status NOT IN ('completed','stopped')").get().n};
  return {jobs, selected:selected || null, counts, queue:db.prepare('SELECT paused,reason FROM queue_control WHERE id=1').get(), page:{anchor,older:exists('<',last)?last:null,newer:exists('>',first)?first:null}, paired:Boolean(pair?.token), online:Boolean(pair?.token && pair.last_seen > Date.now() - 30000), last_seen:pair?.last_seen || 0, code_pending:Boolean(pair?.code && pair.expires > Date.now()), code_expires:pair?.expires || 0};
}
const hash = (s) => createHash("sha256").update(s || "").digest("hex");
function update(id, fields) {
  const keys = Object.keys(fields);
  db.prepare("UPDATE jobs SET " + keys.map((k) => k + "=?").join(",") + " WHERE id=?").run(...Object.values(fields), id);
}
function control(id, action) {
  const j = db.prepare("SELECT * FROM jobs WHERE id=?").get(id);
  if (!j) throw Error("Поручение не найдено.");
  if (["completed", "stopped"].includes(j.status)) return;
  if (action === "resume" && j.status !== "paused") return;
  update(id, { status: action === "resume" ? "queued" : action === "pause" ? "paused" : "stopped", generation: j.generation + 1, error: "", lease: 0, reserved_stage:-1 });
}
function execute(b) {
  refreshLeases();
  const view = () => snapshot(b.pageQuery || b);
  if (b.action === 'list') return view();
  if (b.action === 'queue-resume') {db.exec("UPDATE queue_control SET paused=0,reason='' WHERE id=1"); return view();}
  if (process.env.OWNER_AI_TEST_STDIO === '1' && b.action === 'test-expire') {db.exec("UPDATE jobs SET lease=0 WHERE status='running'"); return view();}
  if (process.env.OWNER_AI_TEST_STDIO === '1' && b.action === 'test-age-device') {db.exec("UPDATE pairing SET last_seen=0"); return view();}
  if (process.env.OWNER_AI_TEST_STDIO === "1" && b.action === "test-list") return view();
  if (b.action === "pair") {
    if (db.prepare("SELECT token FROM pairing WHERE id=1").get()?.token && b.replace !== true) throw Error("Сначала подтвердите замену подключённого компьютера.");
    const code = randomBytes(24).toString("base64url");
    db.prepare("INSERT OR REPLACE INTO pairing(id,code,expires,token,last_seen) VALUES(1,?,?,NULL,0)").run(hash(code), Date.now() + 3e5);
    db.exec("UPDATE jobs SET status='paused',generation=generation+1,lease=0 WHERE status='running'");
    return {...snapshot(), code, expires: Date.now() + 300000};
  }
  if (b.action === "revoke") {
    db.exec("DELETE FROM pairing");
    db.exec("UPDATE jobs SET status='paused',generation=generation+1,lease=0 WHERE status='running'");
    return view();
  }
  if (b.action === "worker-pair") {
    const p = db.prepare("SELECT * FROM pairing WHERE id=1").get();
    if (!p || p.expires < Date.now() || p.code !== hash(b.code)) throw Error("Код недействителен.");
    const token = randomBytes(32).toString("base64url");
    db.prepare("UPDATE pairing SET code=NULL,token=?,expires=0 WHERE id=1").run(hash(token));
    return { token };
  }
  if (b.action?.startsWith("worker-")) {
    const p = db.prepare("SELECT token FROM pairing WHERE id=1").get();
    if (!p?.token || hash(b.token) !== p.token) throw Error("Подключение отозвано.");

    if (["worker-claim", "worker-heartbeat"].includes(b.action)) db.prepare("UPDATE pairing SET last_seen=? WHERE id=1").run(Date.now());
    if (b.action === "worker-claim") {
      if (db.prepare("SELECT paused FROM queue_control WHERE id=1").get().paused) return {job:null,queue_paused:true};
      if (db.prepare("SELECT id FROM jobs WHERE status='running'").get()) return { job: null };
      const j2 = db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1").get();
      if (!j2) return { job: null };
      update(j2.id, { generation: j2.generation + 1 });
      j2.generation++;
      update(j2.id, { status: "running", lease: Date.now() + 6e4 });
      return { job: { ...j2, status: "running", events: JSON.parse(j2.events) } };
    }
    const j = db.prepare("SELECT * FROM jobs WHERE id=?").get(b.id);
    if (!j || j.status !== "running" || j.generation !== b.generation) return { cancelled: true };
    if (b.action === 'worker-quota-pause') {
      db.prepare('UPDATE queue_control SET paused=1,reason=? WHERE id=1').run('Лимит Codex неизвестен или остаток не более 20%. Выдача очереди приостановлена для экономии. Возобновите очередь явно.');
      update(j.id,{status:'queued',generation:j.generation+1,lease:0});
      return {ok:true};
    }
    if (b.action === 'worker-reserve') {
      if (b.stage !== j.stage || j.reserved_stage === j.stage) return {cancelled:true};
      update(j.id,{reserved_stage:j.stage,lease:Date.now()+60000});
      return {cancelled:false};
    }
    if (b.action === "worker-heartbeat") {
      update(j.id, { lease: Date.now() + 6e4 });
      return { cancelled: false };
    }
    if (b.action === "worker-progress") {
      const previous = JSON.parse(j.events);
      if (!Number.isInteger(b.stage) || b.stage !== j.stage + 1 || b.stage > roles.length || !Array.isArray(b.events) || b.events.length !== b.stage || typeof b.result !== 'string' || b.result.length > 16000 || new TextEncoder().encode(JSON.stringify(b.events)).length > 100000) throw Error('Неверный этап.');
      if (JSON.stringify(b.events.slice(0, -1)) !== JSON.stringify(previous)) throw Error('История этапов изменена.');
      const event = b.events.at(-1), [role, model, effort] = roles[j.stage];
      if (!event || event.role !== role || event.model !== model || event.effort !== effort || !/^[a-f0-9]{40}$/.test(event.sha) || typeof event.answer !== 'string' || new TextEncoder().encode(event.answer).length > 16000 || typeof event.skipped !== 'boolean') throw Error('Неверное событие этапа.');
      if (j.stage === 0 && !['DESIGN_REQUIRED: yes', 'DESIGN_REQUIRED: no'].includes(event.answer.split(/\r?\n/, 1)[0])) throw Error('Решение руководителя об этапе дизайна отсутствует.');
      if (event.skipped !== skipStage(j.stage, j.prompt, previous)) throw Error('Неверный статус пропуска этапа.');
      if (j.stage > 0 && (j.stage !== 2 || event.skipped) && event.sha !== previous.at(-1)?.sha) throw Error('SHA этапа изменён вне роли редактора.');
      if (j.stage === 4 && (event.sha !== previous[3]?.sha || event.skipped || !acceptedSHA(event.answer, event.sha))) throw Error('Приёмка не подтверждена на SHA тестирования.');
      if (j.stage === 3 && (event.skipped || !acceptedSHA(event.answer, event.sha))) throw Error('QA не подтверждён.');
      update(j.id, { stage: b.stage, result: j.stage === 4 ? event.answer.split(/\r?\n/).slice(1).join("\n") : "", events: JSON.stringify(b.events), lease: Date.now() + 6e4 });
      return { cancelled: false };
    }
    if (b.action === "worker-finish") {
      if (j.stage !== 5) throw Error("Этапы не завершены.");
      update(j.id, { status: "completed", lease: 0 });
      return { ok: true };
    }
    if (b.action === "worker-error") {
      update(j.id, { status: "paused", lease: 0, error: String(b.error).slice(0, 2e3) });
      return { ok: true };
    }
    throw Error("Invalid worker action");
  }
  if (b.action === "create") {
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(b.id) || typeof b.prompt !== "string" || !b.prompt.trim() || b.prompt.length > 12e3) throw Error("Invalid task");
    const existing = db.prepare("SELECT prompt FROM jobs WHERE id=?").get(b.id);
    if (existing && existing.prompt !== b.prompt.trim()) throw Error("Номер уже использован.");
    db.prepare("INSERT OR IGNORE INTO jobs(id,prompt,status,created) VALUES(?,?,'queued',?)").run(b.id, b.prompt.trim(), Date.now());
  } else if (b.action === "stop-all") {
    db.exec("UPDATE jobs SET status='stopped',generation=generation+1,lease=0 WHERE status NOT IN ('completed','stopped')");
  } else if (["pause", "resume", "stop"].includes(b.action)) control(b.id, b.action);
  else throw Error("Invalid action");
  return view();
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.url !== "/" || !["GET", "POST"].includes(req.method)) throw Error("Invalid request");
    let value;
    if (req.method === "POST") {
      req.setEncoding("utf8");
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 15e5) throw Error("Too large");
      }
      value = execute(JSON.parse(raw));
    } else value = snapshot();
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(value));
  } catch (e) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
  }
});
if (process.env.OWNER_AI_TEST_STDIO === "1") {
  createInterface({ input: process.stdin }).on("line", (line) => {
    try {
      process.stdout.write(JSON.stringify({ ok: true, value: execute(JSON.parse(line)) }) + "\n");
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: e.message }) + "\n");
    }
  });
} else {
  await unlink(socket).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  server.listen(socket, async () => chmod(socket, 0o660));
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  db.close();
  process.exit();
});
