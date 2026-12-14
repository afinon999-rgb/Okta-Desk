import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const roles = [["Руководитель", "gpt-6.3-astra", "max"], ["Дизайнер", "gpt-6.3-astra", "max"], ["Разработчик — единственный редактор", "gpt-6.1-sol", "medium"], ["Независимый тестировщик", "gpt-6.1-sol", "low"], ["Приёмка", "gpt-6.3-astra", "max"]];
function preflight(account, limits, models) {
  if (account.account?.type !== "chatgpt" || !["pro", "prolite", "promax"].includes(account.account?.planType)) throw quotaError("Нужна авторизация ChatGPT Pro.");
  if (limits.ordinaryUsageAllowed !== true) throw quotaError("Обычное использование недоступно; кредиты запрещены.");
  if (!limits.rateLimits) throw quotaError("Основной лимит недоступен.");
  const snapshots = [limits.rateLimits, ...Object.values(limits.rateLimitsByLimitId || {})].filter(Boolean);
  if (snapshots.some((x) => x?.spendControlReached)) throw quotaError("Достигнут лимит расходов.");
  if (snapshots.some(snapshot => !snapshot.primary && !snapshot.secondary)) throw quotaError("Окно лимита неизвестно.");
  const windows = [limits.rateLimits, ...Object.values(limits.rateLimitsByLimitId || {})].filter(Boolean).flatMap((x) => [x?.primary, x?.secondary]).filter(Boolean);
  if (!windows.length || windows.some((w) => !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent >= 80 || (w.resetsAt != null && (!Number.isFinite(w.resetsAt) || w.resetsAt * 1000 <= Date.now())))) throw quotaError("Лимит неизвестен или остаток не превышает 20%.");
  for (const [, model, effort] of roles) {
    const m = models.data?.find((x) => x.model === model);
    if (!m?.supportedReasoningEfforts?.some((x) => x.reasoningEffort === effort)) throw quotaError("Неподдерживаемая модель или усилие: " + model + " " + effort);
  }
}
function quotaError(message) {return Object.assign(Error(message), {quota:true});}
class Codex {
  constructor({ cwd, home, command = "/usr/local/bin/codex" }) {
    this.pending = /* @__PURE__ */ new Map();
    this.seq = 0;
    this.listeners = /* @__PURE__ */ new Set();
    this.child = spawn(command, ["app-server", "--listen", "stdio://"], { cwd, env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home, CODEX_HOME: home + "/.codex" }, detached: true, stdio: ["pipe", "pipe", "ignore"] });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      try {
        const m = JSON.parse(line);
        if (m.id !== void 0 && m.method) {
          this.child.stdin.write(JSON.stringify({ id: m.id, error: { code: -32601, message: "Requests denied" } }) + "\n");
          return;
        }
        const p = this.pending.get(m.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(m.id);
          m.error ? p.reject(Error("Codex отклонил запрос. Проверьте конфигурацию и авторизацию локально.")) : p.resolve(m.result);
        } else for (const f of this.listeners) f(m);
      } catch {
      }
    });
    this.child.on("error", () => this.fail());
    this.child.on("exit", () => this.fail());
  }
  fail() {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("Codex остановлен."));
    }
    this.pending.clear();
    for (const f of [...this.listeners]) f({ method: "internal/closed" });
  }
  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error("Codex: время ожидания истекло."));
        this.close();
      }, 12e4);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  async initialize() {
    await this.call("initialize", { clientInfo: { name: "okta-owner-team", version: "1.0.0" }, capabilities: {experimentalApi: true} });
    this.child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
  }
  async check() {
    try {
    const profiles = await this.call("permissionProfile/list", {});
    if (!["okta-read", "okta-write"].every(id => profiles.data?.some(profile => profile.id === id && profile.allowed === true))) throw Error("Профили изоляции Codex недоступны.");
    preflight(await this.call("account/read", { refreshToken: true }), await this.call("account/rateLimits/read"), await this.call("model/list", { limit: 100 }));
    } catch (error) {throw quotaError(error.message); }
  }
  async turn(threadId, text, model, effort, cwd, write = false) {
    return new Promise(async (resolve, reject) => {
      let output = "", legacy = "";
      const timer = setTimeout(() => {
        cleanup();
        reject(Error("Этап превысил 15 минут."));
        this.close();
      }, 9e5);
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(listener);
      };
      const listener = (m) => {
        if (m.method === "internal/closed") {
          cleanup();
          reject(Error("Процесс Codex прерван."));
          return;
        }
        if (m.params?.threadId !== threadId) return;
        if (m.method === "item/completed" && m.params.item?.type === "agentMessage" && m.params.item?.phase === "final_answer") output = String(m.params.item.text || "");
        if (m.method === "item/completed" && m.params.item?.type === "agentMessage" && m.params.item.phase == null) legacy = String(m.params.item.text || "");
        if (m.method === "turn/completed") {
          cleanup();
          if (new TextEncoder().encode(output || legacy).length > 16000) { reject(Error("Итог этапа превышает лимит 16000 байт. Сократите ответ.")); return; }
          m.params.turn?.status === "completed" && (output || legacy).trim() ? resolve(output || legacy) : reject(Error("Этап не завершён или итоговый ответ отсутствует."));
        }
      };
      this.listeners.add(listener);
      try {
        await this.call("turn/start", { threadId, input: [{ type: "text", text }], model, effort, cwd, approvalPolicy: "never", permissions: write ? "okta-write" : "okta-read" });
      } catch (e) {
        cleanup();
        reject(e);
      }
    });
  }
  close() {
    this.child.stdin.destroy();
    try { process.kill(-this.child.pid, "SIGTERM"); } catch { this.child.kill("SIGTERM"); }
    this.fail();
    setTimeout(() => { if (this.child.exitCode === null) { try { process.kill(-this.child.pid, "SIGKILL"); } catch { this.child.kill("SIGKILL"); } } }, 1500).unref();
  }
}
export {
  Codex,
  preflight,
  roles
};

export function skipStage(stage, prompt, events) {
  if (stage === 1) return !events[0]?.answer.split(/\r?\n/).some(line => line === 'DESIGN_REQUIRED: yes');
  return stage === 2 && prompt.startsWith('[Проверка]');
}

export function acceptedSHA(answer, sha) {
  return typeof answer === 'string' && answer.split(/\r?\n/, 1)[0] === 'ACCEPTED SHA ' + sha && !answer.includes('REJECTED') && answer.split(/\r?\n/).slice(1).join('\n').trim().length > 0;
}

export async function reservedTurn(client, reserve, params, text, write) {
  const reservation = await reserve();
  if (reservation.cancelled) return {cancelled:true};
  const thread = await client.call('thread/start', params);
  if (thread.activePermissionProfile?.id !== params.permissions) throw Error('Профиль изоляции не подтверждён.');
  return {answer:await client.turn(thread.thread.id, text, params.model, params.effort, params.cwd, write)};
}

export function compactContext(events) {
  const seen = new Map();
  return events.filter(event=>!event.skipped).map(event=>{
    const previous = seen.get(event.answer);
    if (!previous) seen.set(event.answer, event.role);
    return `${event.role} · SHA ${event.sha}\n${previous ? 'Ответ полностью совпадает с ответом роли «' + previous + '» выше.' : event.answer}`;
  }).join('\n\n');
}
