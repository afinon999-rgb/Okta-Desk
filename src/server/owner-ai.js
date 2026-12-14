import { check, json } from "./common.js";
const personalOwner = (v, env) => Boolean(v?.staff_access && v.is_owner && v.role !== "assistant" && env.TEAM_OWNER_EMAIL?.trim() && v.account_email?.trim().toLowerCase() === env.TEAM_OWNER_EMAIL.trim().toLowerCase());
async function ownerAI(req, env, v) {
  check(personalOwner(v, env), "Доступно только личному владельцу.", 403);
  const origin = req.headers.get("Origin");
  check(origin ? origin === new URL(req.url).origin : req.headers.get("Sec-Fetch-Site") === "same-origin", "Откройте приложение в своём браузере.", 403);
  check(["GET", "POST"].includes(req.method), "Метод недоступен.", 405);
  const bridge = env.OWNER_AI || queueBridge(env);
  check(bridge, "Команда ИИ пока не подключена.", 503);
  let body;
  if (req.method === "POST") {
    body = await readBoundedJSON(req, 50000);
    check(["create", "pause", "resume", "stop", "stop-all", "pair", "revoke", "queue-resume"].includes(body.action), "Неизвестная команда.", 400);
    check(typeof body.id === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(body.id), "Неверный номер поручения.", 400);
    if (body.action === "create") check(typeof body.prompt === "string" && body.prompt.trim().length > 0 && body.prompt.length <= 12e3, "Введите поручение до 12000 символов.", 400);
  }
  const search = new URL(req.url).searchParams;
  const query = Object.fromEntries(['cursor','direction','anchor','filter','selected'].filter(key=>search.has(key)).map(key=>[key,search.get(key)]));
  try { return json(await bridge('POST', req.method === 'GET' ? {action:'list',pageQuery:query} : body)); }
  catch { return json({error:'Команда ИИ временно недоступна. Сайт продолжает работать.'}, 503); }
}
export {
  ownerAI,
  personalOwner
};

export async function ownerAIWorker(req, env = {}) {
  const bridge = queueBridge(env);
  if (!bridge) return json({error:'Команда ИИ пока не подключена.'}, 503);
  if (req.method !== 'POST') return json({error:'Метод недоступен.'}, 405);
  const origin = req.headers.get('Origin');
  if (origin && origin !== new URL(req.url).origin) return json({error:'Источник недоступен.'}, 403);
  if (req.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return json({error:'Ожидается JSON.'}, 415);
  try {
    const body = await readBoundedJSON(req, 160 * 1024);
    if (!['worker-pair', 'worker-claim', 'worker-heartbeat', 'worker-progress', 'worker-finish', 'worker-error', 'worker-quota-pause', 'worker-reserve'].includes(body.action)) return json({error:'Команда недоступна.'}, 400);
    try { return json(await bridge('POST', body)); }
    catch (error) { return json({error:error.status === 403 ? 'Подключение недействительно.' : 'Команда ИИ временно недоступна.'}, error.status === 403 ? 403 : 503); }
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


// No imports or queue connections on website startup. Node 24, REG.RU only.
export function queueBridge(env) {
  const runtime = globalThis.process;
  if (!runtime?.getBuiltinModule || runtime.env.OWNER_AI_SOCKET !== '/run/okta-owner-ai/team.sock' || !runtime.env.OKTA_DATA_DIR?.startsWith('/') || runtime.env.OKTA_PUBLIC_ORIGIN !== env.OKTA_PUBLIC_ORIGIN || !env.OKTA_PUBLIC_ORIGIN?.startsWith('https://') || runtime.env.TEAM_OWNER_EMAIL?.trim().toLowerCase() !== env.TEAM_OWNER_EMAIL?.trim().toLowerCase()) return null;
  const http = runtime.getBuiltinModule('node:http');
  return (method, body) => new Promise((resolve, reject) => {
    const request = http.request({socketPath:'/run/okta-owner-ai/team.sock', path:'/', method, headers:{'Content-Type':'application/json'}}, response => {
      response.setEncoding('utf8');
      let text = '';
      response.on('data', chunk => { text += chunk; if (new TextEncoder().encode(text).length > 4 * 1024 * 1024) request.destroy(); });
      response.on('error', () => reject(Error('Очередь недоступна.')));
      response.on('end', () => {
        if (response.statusCode !== 200) { reject(Object.assign(Error('Запрос отклонён.'), {status:403})); return; }
        try { resolve(JSON.parse(text)); } catch { reject(Error('Ответ очереди недоступен.')); }
      });
    });
    request.setTimeout(5000, () => request.destroy());
    request.on('error', () => reject(Error('Очередь недоступна.')));
    request.end(body ? JSON.stringify(body) : undefined);
  });
}
