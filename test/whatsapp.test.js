"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const fs = require("fs"); const os = require("os"); const path = require("path");

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "viagens-wa-"));
process.env.ADMIN_USER = "erick"; process.env.ADMIN_PASSWORD = "segredo123";
process.env.WA_DELAY_MS = "0"; process.env.WA_AGENDADOR = "0";
process.env.WA_HOOK_KEY = "chave-do-webhook-1234"; process.env.WAHA_API_KEY = "k";

// WAHA falso
const enviadas = [], verificadas = []; let statusWaha = "WORKING";
const waha = http.createServer((req, res) => {
  let b = ""; req.on("data", d => b += d); req.on("end", () => {
    if (req.headers["x-api-key"] !== "k") { res.statusCode = 401; return res.end("{}"); }
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/sessions/default") return res.end(JSON.stringify({ status: statusWaha, me: { id: "5511999990000@c.us", pushName: "Chip" } }));
    if (req.url.startsWith("/api/contacts/check-exists")) {
      const fone = new URL(req.url, "http://x").searchParams.get("phone"); verificadas.push(fone);
      if (fone === "5511900000000") return res.end(JSON.stringify({ numberExists: false }));
      // contas antigas do Brasil não têm o 9 extra
      if (fone === "5511988887777") return res.end(JSON.stringify({ numberExists: true, chatId: "551188887777@c.us" }));
      return res.end(JSON.stringify({ numberExists: true, chatId: fone + "@c.us" }));
    }
    if (req.url === "/api/sendText") { enviadas.push(JSON.parse(b)); return res.end("{}"); }
    if (req.url === "/api/default/auth/qr") { res.setHeader("content-type", "image/png"); return res.end(Buffer.from("png")); }
    res.end("{}");
  });
});
let base, server, lembr;
test.before(async () => {
  await new Promise(r => waha.listen(0, r));
  process.env.WAHA_URL = `http://127.0.0.1:${waha.address().port}`;
  const { createApp } = require("../server/index.js");
  lembr = require("../server/lembretes.js");
  server = createApp().listen(0); await new Promise(r => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); waha.close(); });

function cliente() {
  let cookie = "";
  return async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    const ct = r.headers.get("content-type") || "";
    return { status: r.status, body: ct.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
}
const espera = async (cond, ms = 3000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise(r => setTimeout(r, 25)); };
const somaDias = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

test("modelos: linhas com campo vazio somem e o telefone é normalizado", () => {
  assert.equal(lembr.preencher("Oi {nome}\n📍 {endereco}\nFim", { nome: "Ana", endereco: "" }), "Oi Ana\nFim");
  assert.equal(lembr.normalizarTelefone("(11) 91234-5678"), "5511912345678");
  assert.equal(lembr.normalizarTelefone("+55 11 91234-5678"), "5511912345678");
  assert.equal(lembr.normalizarTelefone("123"), null);
});

test("gera contagem, hospedagem, voo e pagamento no dia certo", () => {
  const cfg = lembr.lerConfig(); const hoje = "2027-03-01";
  const dados = {
    viagem: { nome: "Lisboa 2027", destino: "Lisboa", inicio: "2027-03-08", fim: "2027-03-20" },
    passageiros: { pA: { id: "pA", nome: "Ana Souza", telefone: "11912345678" }, pB: { id: "pB", nome: "Bia", telefone: "" } },
    hospedagens: { h1: { id: "h1", nome: "Hotel Sol", endereco: "Rua X, 10", horaIn: "14:00", checkin: "2027-03-02" } },
    voos: { v1: { id: "v1", origem: "GRU", destino: "LIS", numero: "LA8084", partida: "2027-03-02T22:30", localizador: "ABC123", passageiros: ["pA"], cartoes: [{ id: "f", passageiro: "pA" }] } },
    despesas: { d1: { valor: 120000, forma: "pix", data: "2027-03-05", pagador: "pA", dividir: true, participantes: ["pA", "pB"] } },
    pagamentos: {},
  };
  const it = lembr.gerarLembretes("x", dados, hoje, cfg);
  assert.deepEqual(it.map(i => i.chave).sort(), ["contagem:7", "hosp:h1", "pag:2027-03", "voo:v1"].sort());
  assert.ok(it.every(i => i.passageiro.id === "pA"), "quem não tem telefone não recebe");
  const t = Object.fromEntries(it.map(i => [i.tipo, i.texto]));
  assert.match(t.contagem, /Ana, faltam \*7 dias\*.*Lisboa 2027.*para \*Lisboa\*/s);
  assert.match(t.hospedagem, /Hotel Sol.*Rua X, 10.*14:00/s);
  assert.doesNotMatch(t.hospedagem, /Reserva/);
  assert.match(t.voo, /GRU → LIS.*LA8084.*02\/03\/2027 às 22:30.*cartão de embarque/s);
  assert.match(t.pagamento, /R\$ 600,00/);
  // depois de pago, não cobra
  dados.pagamentos["2027-03_pA"] = {};
  assert.ok(!lembr.gerarLembretes("x", dados, hoje, cfg).some(i => i.tipo === "pagamento"));
});

test("fluxo: só admin configura, boas-vindas sem repetir, lembrete diário e PARAR", async () => {
  const adm = cliente();
  await adm("POST", "/api/login", { username: "erick", password: "segredo123" });
  const t = (await adm("POST", "/api/trips", { nome: "Japão" })).body.id;
  const hoje = lembr.agoraLocal().data;
  await adm("PUT", `/api/trips/${t}/docs/viagem/info`, { nome: "Japão 2027", destino: "Tóquio", inicio: somaDias(hoje, 7), fim: somaDias(hoje, 20) });
  await adm("PUT", `/api/trips/${t}/docs/passageiros/pA`, { nome: "Ana Souza", telefone: "(11) 91234-5678" });
  await adm("PUT", `/api/trips/${t}/docs/passageiros/pB`, { nome: "Bia Lima", telefone: "11 98888-7777" });
  await adm("PUT", `/api/trips/${t}/docs/passageiros/pC`, { nome: "Caio" });
  await adm("PUT", `/api/trips/${t}/docs/passageiros/pD`, { nome: "Duda", telefone: "11 97777-6666", lembretes: false });

  // participante não mexe
  await adm("POST", `/api/trips/${t}/membros`, { username: "bia", nome: "Bia", senha: "temp1234", passageiro_id: "pB" });
  const bia = cliente(); await bia("POST", "/api/login", { username: "bia", password: "temp1234" });
  for (const [m, u] of [["GET", "/api/admin/whatsapp"], ["PUT", "/api/admin/whatsapp"], ["POST", "/api/admin/whatsapp/conectar"], ["GET", "/api/admin/whatsapp/qr"], ["POST", "/api/admin/whatsapp/teste"], ["GET", `/api/trips/${t}/lembretes`], ["POST", `/api/trips/${t}/lembretes/boas-vindas`]])
    assert.equal((await bia(m, u, m === "GET" ? undefined : {})).status, 403, m + " " + u);

  const cfg = (await adm("GET", "/api/admin/whatsapp")).body;
  assert.equal(cfg.sessao.status, "WORKING");
  assert.ok(!JSON.stringify(cfg).includes("91234"), "telefone completo não aparece no log");
  assert.equal((await adm("PUT", "/api/admin/whatsapp", { hora: 30 })).status, 400);
  assert.equal((await adm("PUT", "/api/admin/whatsapp", { ativo: true, hora: 0, modelos: { boasVindas: "Fala {nome}! Bem-vindo à {viagem}." } })).status, 200);
  assert.equal((await adm("GET", "/api/admin/whatsapp/qr")).status, 200);

  // boas-vindas: Ana e Bia (Caio sem telefone, Duda optou por sair)
  const r1 = (await adm("POST", `/api/trips/${t}/lembretes/boas-vindas`)).body;
  assert.equal(r1.enfileiradas, 2); assert.deepEqual(r1.semTelefone, ["Caio"]);
  await espera(() => enviadas.length >= 2);
  assert.deepEqual(enviadas.map(e => e.chatId).sort(), ["551188887777@c.us", "5511912345678@c.us"]);
  assert.equal(enviadas.find(e => e.chatId.startsWith("551191")).text, "Fala Ana! Bem-vindo à Japão 2027.");
  const r2 = (await adm("POST", `/api/trips/${t}/lembretes/boas-vindas`)).body;
  assert.equal(r2.enfileiradas, 0); assert.equal(r2.jaEnviadas, 2);
  // número sem WhatsApp: erro claro e nada é enviado
  const sem = await adm("POST", "/api/admin/whatsapp/teste", { telefone: "11 90000-0000" });
  assert.equal(sem.status, 502); assert.match(sem.body.erro, /não tem WhatsApp/);
  await new Promise(r => setTimeout(r, 100)); assert.equal(enviadas.length, 2);

  // lembretes automáticos só para viagens ativadas
  enviadas.length = 0;
  let r = await lembr.rodarLembretes(); assert.equal(r.pulado, true);
  const st = (await adm("PUT", `/api/trips/${t}/lembretes`, { ativo: true })).body; assert.equal(st.ativo, true);
  // PARAR pela resposta no WhatsApp
  const hook = (body, k = "chave-do-webhook-1234") => fetch(`${base}/api/wa/webhook?k=${k}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await hook({}, "errada-errada-errada")).status, 401);
  await hook({ event: "message", payload: { from: "5511988887777@c.us", body: " parar ", fromMe: false } });
  await espera(() => enviadas.length >= 1); assert.match(enviadas[0].text, /não receberá mais/); enviadas.length = 0;

  r = await lembr.rodarLembretes();
  assert.equal(r.enviados, 1);
  assert.equal(enviadas.length, 1); assert.equal(enviadas[0].chatId, "5511912345678@c.us");
  assert.ok(verificadas.includes("5511988887777") && verificadas.length >= 3);
  assert.match(enviadas[0].text, /Ana, faltam \*7 dias\*/);
  r = await lembr.rodarLembretes(); assert.equal(r.pulado, true, "uma rodada por dia");

  const l = (await adm("GET", `/api/trips/${t}/lembretes`)).body;
  assert.equal(l.ativo, true); assert.equal(l.boasVindasEnviadas, 2);
  assert.ok(l.log.some(x => x.tipo === "contagem" && x.status === "enviado"));

  // WhatsApp desconectado: não envia e avisa
  statusWaha = "SCAN_QR_CODE";
  assert.equal((await adm("POST", `/api/trips/${t}/lembretes/boas-vindas`)).status, 409);
  statusWaha = "WORKING";
});
