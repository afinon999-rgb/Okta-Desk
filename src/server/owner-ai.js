import { check, json } from "./common.js";
const personalOwner = (v, env) => Boolean(v?.staff_access && v.is_owner && v.role !== "assistant" && env.TEAM_OWNER_EMAIL?.trim() && v.account_email?.trim().toLowerCase() === env.TEAM_OWNER_EMAIL.trim().toLowerCase());
async function ownerAI(req, env, v) {
  check(personalOwner(v, env), "Доступно только личному владельцу.", 403);
  const origin = req.headers.get("Origin");
  check(origin ? origin === new URL(req.url).origin : req.headers.get("Sec-Fetch-Site") === "same-origin", "Откройте приложение в своём браузере.", 403);
  check(["GET", "POST"].includes(req.method), "Метод недоступен.", 405);
  const bridge = env.OWNER_AI || globalThis.OKTA_OWNER_AI;
  check(bridge, "Команда ИИ пока не подключена.", 503);
  let body;
  if (req.method === "POST") {
    body = await readBoundedJSON(req, 50000);
    check(["create", "pause", "resume", "stop", "stop-all", "pair", "revoke"].includes(body.action), "Неизвестная команда.", 400);
    check(typeof body.id === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(body.id), "Неверный номер поручения.", 400);
    if (body.action === "create") check(typeof body.prompt === "string" && body.prompt.trim().length > 0 && body.prompt.length <= 12e3, "Введите поручение до 12000 символов.", 400);
  }
  const result = await bridge(req.method, body);
  return json(result);
}
export {
  ownerAI,
  personalOwner
};

export async function ownerAIWorker(req) {
  const bridge = globalThis.OKTA_OWNER_AI;
  if (!bridge) return json({error:'Команда ИИ пока не подключена.'}, 503);
  if (req.method !== 'POST') return json({error:'Метод недоступен.'}, 405);
  const origin = req.headers.get('Origin');
  if (origin && origin !== new URL(req.url).origin) return json({error:'Источник недоступен.'}, 403);
  if (req.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return json({error:'Ожидается JSON.'}, 415);
  try {
    const body = await readBoundedJSON(req, 160 * 1024);
    if (!['worker-pair', 'worker-claim', 'worker-heartbeat', 'worker-progress', 'worker-finish', 'worker-error'].includes(body.action)) return json({error:'Команда недоступна.'}, 400);
    const result = await bridge('POST', body);
    return json(result);
  } catch {
    return json({error:'Подключение недействительно или служба недоступна.'}, 403);
  }
}

export async function readBoundedJSON(req, limit) {
  if (Number(req.headers.get('Content-Length')) > limit) throw Error('Тело запроса слишком большое.');
  const reader = req.body?.getReader();
  if (!reader) throw Error('Пустой запрос.');
  let length = 0;
  const chunks = [];
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw Error('Тело запроса слишком большое.');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
