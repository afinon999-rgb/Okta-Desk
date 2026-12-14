import { mkdir, readFile, writeFile, stat, chmod } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Codex, roles, skipStage, acceptedSHA, reservedTurn, compactContext } from "./protocol.mjs";
process.umask(0o077);
if (process.env.OWNER_AI_SUPPORTED_REGION !== "confirmed") throw Error("Подтвердите поддерживаемую страну: OWNER_AI_SUPPORTED_REGION=confirmed");
const connection = process.env.OWNER_AI_CONNECTION;
if (!connection || !path.isAbsolute(connection)) throw Error("OWNER_AI_CONNECTION должен быть вне рабочего каталога");
const base = new URL(process.env.OWNER_AI_URL), root = process.env.OWNER_AI_WORK, home = process.env.HOME;
if (base.protocol !== "https:" || !root || !path.isAbsolute(root)) throw Error("Нужны HTTPS OWNER_AI_URL и абсолютный OWNER_AI_WORK");
await mkdir(root, { recursive: true, mode: 0o700 });
const command = process.env.OWNER_AI_CODEX_COMMAND, codexHome = process.env.OWNER_AI_CODEX_HOME;
if (!command || !codexHome || codexHome === home || connection === root || connection.startsWith(root + "/")) throw Error("Нужны отдельный root-owned launcher, отдельный Codex home и connection вне work.");
const wrapper = await stat(command), profile = await stat(codexHome), connectionDir = await stat(path.dirname(connection));
if (wrapper.uid !== 0 || wrapper.mode & 0o022 || profile.uid === process.getuid() || connectionDir.uid !== process.getuid() || connectionDir.mode & 0o077) throw Error("Небезопасные права launcher, Codex home или connection directory.");
async function post(data) {
  const r = await fetch(new URL("/api/owner-ai-worker", base), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data), signal: AbortSignal.timeout(15e3), redirect: "error" });
  if (!r.ok) throw Error("Служба недоступна или подключение отозвано.");
  return r.json();
}
let token;
if (process.env.OWNER_AI_PAIR_CODE) {
  token = (await post({ action: "worker-pair", code: process.env.OWNER_AI_PAIR_CODE })).token;
  await writeFile(connection, JSON.stringify({ origin: base.origin, token }), { mode: 0o600 });
} else {
  const saved = JSON.parse(await readFile(connection, "utf8"));
  if (saved.origin !== base.origin) throw Error("Сайт отличается от сохранённого.");
  token = saved.token;
}
let stopped = false, current;
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  stopped = true;
  current?.close();
});
const git = (cwd, args) => execFileSync("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "-c", "safe.directory=" + cwd, "-c", "protocol.file.allow=never", "-C", cwd, ...args], { env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
while (!stopped) {
  let assigned;
  try {
    const { job } = await post({ action: "worker-claim", token });
    assigned = job;
    if (!job) {
      await pause(5e3);
      continue;
    }
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(job.id) || !Number.isInteger(job.generation)) throw Error("Неверное назначение.");
    const cwd = path.join(root, job.id);
    await mkdir(cwd, { recursive: true, mode: 0o770 });
    await chmod(cwd, 0o2770);
    try {
      git(cwd, ["rev-parse", "HEAD"]);
    } catch {
      git(cwd, ["clone", "--no-local", "--single-branch", "--branch", "main", "https://github.com/afinon999-rgb/Okta-Desk.git", "."]);
      git(cwd, ["checkout", "-b", "owner-ai/" + job.id]);
    }
    if (job.stage > 0 && job.events.at(-1)?.sha !== git(cwd, ["rev-parse", "HEAD"])) throw Error("SHA возобновления отличается.");
    const client = new Codex({ cwd, home: process.env.OWNER_AI_CODEX_HOME || home, command: process.env.OWNER_AI_CODEX_COMMAND || "/usr/local/bin/codex" });
    current = client;
    let cancelled = false, checking = false;
    const heartbeat = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const r = await post({ action: "worker-heartbeat", token, id: job.id, generation: job.generation });
        if (r.cancelled) {
          cancelled = true;
          client.close();
        }
      } catch {
        cancelled = true;
        client.close();
      } finally {
        checking = false;
      }
    }, 5e3);
    const send = (action, body = {}) => post({ action, token, id: job.id, generation: job.generation, ...body });
    try {
      await client.initialize();
      let events = job.events, context = compactContext(job.events);
      for (let stage = job.stage; stage < roles.length; stage++) {
        if (cancelled || stopped) break;
        const [role, model, effort] = roles[stage], sha = git(cwd, ["rev-parse", "HEAD"]);
        const skip = skipStage(stage, job.prompt, events);
        if (skip) {
          events = [...events, {role, model, effort, sha, skipped:true, answer:'Этап не требуется для этого поручения.'}];
          const response = await send('worker-progress', {stage:stage + 1, events, result:''});
          if (response.cancelled) {cancelled = true; break;}
          continue;
        }
        await client.check();
        const status = git(cwd, ["status", "--porcelain"]);
        if (stage !== 2 && status) throw Error("Рабочая копия содержит непроверенные изменения.");
        const turnParams = {model, effort, cwd, approvalPolicy:'never', permissions:stage===2 && !job.prompt.startsWith('[Проверка]')?'okta-write':'okta-read', ephemeral:true};
        const outcome = await reservedTurn(client, async()=>cancelled||stopped?{cancelled:true}:send('worker-reserve',{stage}), turnParams, `Роль: ${role}. Руководитель: первая строка ответа должна быть ровно DESIGN_REQUIRED: yes, если нужна работа дизайнера UI, иначе DESIGN_REQUIRED: no. ${stage === 2 && !job.prompt.startsWith("[Проверка]") ? "Единственный редактор файлов. Коммит сделает launcher." : "Только анализ, не изменяй файлы."} Только синтетика. Публикация и сеть запрещены. Проверяемый SHA ${sha}. При провале проверки явно напиши REJECTED. Для успешного QA и приёмки ПЕРВАЯ строка ответа должна быть ровно ACCEPTED SHA ${sha}. После неё обязателен содержательный итог. Пиши по делу, без повторного пересказа поручения и прошлых ответов. Ответ должен быть до 16000 байт UTF-8.
Поручение: ${job.prompt}
Контекст подтверждённых этапов (не повторяй его в ответе): ${context}`, stage === 2 && !job.prompt.startsWith("[Проверка]"));
        if (outcome.cancelled) {cancelled=true;break;}
        const answer=outcome.answer;
        if (cancelled || stopped) break;
        if (stage === 2 && !job.prompt.startsWith("[Проверка]") && git(cwd, ["status", "--porcelain"])) {
          git(cwd, ["add", "--all"]);
          git(cwd, ["-c", "user.name=Owner Team", "-c", "user.email=synthetic@localhost", "commit", "-qm", "Owner AI synthetic assignment"]);
        }
        const after = git(cwd, ["rev-parse", "HEAD"]);
        if (stage !== 2 && (sha !== after || git(cwd, ["status", "--porcelain"]))) throw Error("Изменения вне роли редактора.");
        if (stage === 0 && !["DESIGN_REQUIRED: yes", "DESIGN_REQUIRED: no"].includes(answer.split(/\r?\n/, 1)[0])) throw Error("Руководитель не определил необходимость дизайна.");
        if (stage >= 3 && (!acceptedSHA(answer, sha))) throw Error("Проверка отклонена. Изучите вывод проверки на компьютере.");
        events = [...events, { role, model, effort, sha: after, skipped:false, answer }];
        context = compactContext(events);
        const r = await send("worker-progress", { stage: stage + 1, events, result: stage === 4 ? answer : "" });
        if (r.cancelled) {
          cancelled = true;
          break;
        }
      }
      if (!cancelled && !stopped) await send("worker-finish");
    } catch (e) {
      if (!cancelled) await send(e.quota ? "worker-quota-pause" : "worker-error", { error: e.message }).catch(() => {
      });
    } finally {
      clearInterval(heartbeat);
      client.close();
      current = null;
    }
  } catch (e) {
    if (assigned) await post({action:"worker-error", token, id:assigned.id, generation:assigned.generation, error:e.message}).catch(() => {});
    console.error(e.message);
    await pause(5e3);
  }
}
