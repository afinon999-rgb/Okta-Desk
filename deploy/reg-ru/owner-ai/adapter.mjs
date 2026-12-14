import http from "node:http";
const ownerAIAdapter = (socketPath) => (method, body) => new Promise((resolve, reject) => {
  const req = http.request({ socketPath, path: "/", method, headers: { "Content-Type": "application/json" } }, (res) => {
    res.setEncoding("utf8");
    let raw = "";
    res.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 2e6) req.destroy(Error("Response too large"));
    });
    res.on("end", () => {
      try {
        const data = JSON.parse(raw);
        res.statusCode === 200 ? resolve(data) : reject(Error(data.error || "Команда ИИ недоступна."));
      } catch (e) {
        reject(e);
      }
    });
  });
  req.setTimeout(1e4, () => req.destroy(Error("Команда ИИ не отвечает.")));
  req.on("error", () => reject(Error("Команда ИИ офлайн. Поручение не подтверждено; повторите с тем же номером.")));
  req.end(body ? JSON.stringify(body) : void 0);
});
export {
  ownerAIAdapter
};
