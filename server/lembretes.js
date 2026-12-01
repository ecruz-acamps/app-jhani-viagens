"use strict";
/* Lembretes por WhatsApp, usando o WAHA (https://waha.devlike.pro) rodando em outro container.
   - mensagens padrão em português, editáveis pelo administrador (placeholders {nome}, {viagem}...);
   - boas-vindas enviada pelo organizador quando termina de cadastrar os passageiros;
   - lembretes automáticos todo dia na hora configurada (contagem regressiva, hospedagem, voo, pagamento);
   - cada mensagem é registrada em wa_log e nunca é enviada duas vezes;
   - a pessoa pode responder PARAR para sair. */
const crypto = require("crypto");
const { db } = require("./db");

const WAHA_URL = (process.env.WAHA_URL || "").replace(/\/+$/, "");
const WAHA_KEY = process.env.WAHA_API_KEY || "";
const SESSAO = "default";
const TZ = process.env.TZ_LEMBRETES || process.env.TZ || "America/Sao_Paulo";
const DELAY_MS = process.env.WA_DELAY_MS !== undefined ? Number(process.env.WA_DELAY_MS) : null; // null = aleatório 4–9 s

db.exec(`
CREATE TABLE IF NOT EXISTS wa_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id TEXT NOT NULL,
  passageiro_id TEXT NOT NULL,
  telefone TEXT NOT NULL,
  tipo TEXT NOT NULL,
  chave TEXT NOT NULL,
  texto TEXT NOT NULL,
  status TEXT NOT NULL,
  erro TEXT,
  tentativas INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (trip_id, passageiro_id, chave)
);
CREATE TABLE IF NOT EXISTS wa_optout (telefone TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
`);

/* ---------- configuração ---------- */
const MODELOS = {
  boasVindas: `Olá, {nome}! 🌎✈️

Você está dentro da viagem *{viagem}*{paraDestino}! Eu sou o assistente da viagem e vou te avisar por aqui de tudo o que importa: contagem regressiva, hospedagem, voos e o valor de cada mês.

📅 {periodo}

Se preferir não receber os avisos, é só responder *PARAR*.

Vai ser incrível! 🎉`,
  contagem: `⏳ {nome}, faltam *{diasTexto}* para a viagem *{viagem}*{paraDestino}!

Já conferiu passaporte e documentos? 🛂`,
  partida: `🎉 Chegou o dia, {nome}! Hoje começa a viagem *{viagem}*{paraDestino}.

Boa viagem e aproveite cada minuto! ✈️`,
  hospedagem: `🏨 {nome}, amanhã começa a sua hospedagem em *{local}*!

📍 {endereco}
🕑 Check-in a partir das {hora}
🔖 Reserva: {reserva}`,
  voo: `✈️ {nome}, amanhã é dia de voo!

*{origem} → {destino}* {numero}
🕑 Partida: {partida}
🔖 Localizador: {localizador}
{cartao}`,
  pagamento: `💳 {nome}, o valor de {mes} da viagem *{viagem}* é *{valor}*.

Ainda falta pagar *{restante}* no total.`,
};
const DIAS_CONTAGEM = [30, 15, 7, 3, 1];

function lerConfig() {
  const r = db.prepare("SELECT valor FROM settings WHERE chave = 'whatsapp_config'").get();
  let c = {}; try { c = r ? JSON.parse(r.valor) : {}; } catch { c = {}; }
  const hora = Number.isInteger(c.hora) && c.hora >= 0 && c.hora <= 23 ? c.hora : 9;
  const dia = Number.isInteger(c.diaCobranca) && c.diaCobranca >= 1 && c.diaCobranca <= 28 ? c.diaCobranca : 1;
  return { ativo: !!c.ativo, hora, diaCobranca: dia, modelos: { ...MODELOS, ...(c.modelos || {}) } };
}
function gravarConfig(entrada) {
  const atual = lerConfig();
  const modelos = { ...atual.modelos };
  if (entrada.modelos && typeof entrada.modelos === "object") {
    for (const k of Object.keys(MODELOS)) {
      const v = entrada.modelos[k];
      if (typeof v === "string") modelos[k] = v.trim() ? v.slice(0, 2000) : MODELOS[k];
    }
  }
  const novo = {
    ativo: entrada.ativo === undefined ? atual.ativo : !!entrada.ativo,
    hora: entrada.hora === undefined ? atual.hora : Number(entrada.hora),
    diaCobranca: entrada.diaCobranca === undefined ? atual.diaCobranca : Number(entrada.diaCobranca),
    modelos,
  };
  if (!Number.isInteger(novo.hora) || novo.hora < 0 || novo.hora > 23) return { erro: "A hora precisa estar entre 0 e 23." };
  if (!Number.isInteger(novo.diaCobranca) || novo.diaCobranca < 1 || novo.diaCobranca > 28) return { erro: "O dia do lembrete de pagamento precisa estar entre 1 e 28." };
  db.prepare("INSERT INTO settings (chave, valor) VALUES ('whatsapp_config', ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor").run(JSON.stringify(novo));
  return { ok: true };
}
const chaveViagem = tid => "lembretes:" + tid;
const viagemAtiva = tid => !!db.prepare("SELECT 1 FROM settings WHERE chave = ?").get(chaveViagem(tid));
function ativarViagem(tid, on) {
  if (on) db.prepare("INSERT OR IGNORE INTO settings (chave, valor) VALUES (?, '1')").run(chaveViagem(tid));
  else db.prepare("DELETE FROM settings WHERE chave = ?").run(chaveViagem(tid));
}

/* ---------- WAHA ---------- */
const configurado = () => !!WAHA_URL;
async function waha(metodo, caminho, corpo, extra = {}) {
  if (!WAHA_URL) throw new Error("O WhatsApp não está instalado. Rode ./instalador.sh e ative o WhatsApp.");
  const r = await fetch(WAHA_URL + caminho, {
    method: metodo,
    headers: { ...(WAHA_KEY ? { "X-Api-Key": WAHA_KEY } : {}), ...(corpo ? { "content-type": "application/json" } : {}), ...(extra.headers || {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(20e3),
  });
  if (extra.bruto) return r;
  const txt = await r.text();
  let j = null; try { j = txt ? JSON.parse(txt) : null; } catch { /* texto puro */ }
  if (!r.ok) throw Object.assign(new Error((j && (j.message || j.error)) || txt.slice(0, 200) || "HTTP " + r.status), { status: r.status });
  return j;
}
async function statusSessao() {
  if (!configurado()) return { instalado: false, status: "NAO_INSTALADO" };
  try {
    const s = await waha("GET", `/api/sessions/${SESSAO}`);
    return { instalado: true, status: s.status, numero: s.me && s.me.id ? String(s.me.id).replace(/@.*/, "") : null, nome: s.me && s.me.pushName || null };
  } catch (e) {
    if (e.status === 404) return { instalado: true, status: "STOPPED" };
    return { instalado: true, status: "INDISPONIVEL", erro: "Não consegui falar com o WAHA (" + e.message + "). Veja ./instalador.sh logs." };
  }
}
async function conectar() {
  try { await waha("POST", `/api/sessions/${SESSAO}/start`, {}); }
  catch (e) { if (e.status === 404) await waha("POST", "/api/sessions", { name: SESSAO, start: true }); else if (e.status !== 422 && e.status !== 409) throw e; }
}
async function desconectar() { try { await waha("POST", `/api/sessions/${SESSAO}/logout`, {}); } catch (e) { if (e.status !== 404 && e.status !== 422) throw e; } }
async function qr() {
  const r = await waha("GET", `/api/${SESSAO}/auth/qr`, null, { bruto: true, headers: { Accept: "image/png" } });
  if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}

function normalizarTelefone(t) {
  let n = String(t || "").replace(/\D/g, "").replace(/^00/, "");
  if (!n) return null;
  if (n.startsWith("0")) n = n.replace(/^0+/, "");
  if (n.length === 10 || n.length === 11) n = "55" + n; // número brasileiro sem o código do país
  return n.length >= 11 && n.length <= 15 ? n : null;
}
const pausa = ms => new Promise(r => setTimeout(r, ms));
let cadeia = Promise.resolve();
/* Pergunta ao WhatsApp qual é o endereço (chatId) real do número. No Brasil, contas antigas não têm o 9
   extra, e o WhatsApp novo usa um identificador próprio (LID): montar "número@c.us" na mão dá "No LID for user". */
const chatIds = new Map();
async function resolverChatId(tel) {
  if (chatIds.has(tel)) return chatIds.get(tel);
  let r = null;
  try { r = await waha("GET", `/api/contacts/check-exists?phone=${encodeURIComponent(tel)}&session=${SESSAO}`); } catch { /* versão sem esse recurso: usa o formato padrão */ }
  if (r && r.numberExists === false) throw new Error(`O número +${tel} não tem WhatsApp. Confira o DDD e o número.`);
  const id = r && typeof r.chatId === "string" && r.chatId ? r.chatId : tel + "@c.us";
  chatIds.set(tel, id);
  return id;
}
function enviarTexto(telefone, texto) {
  // um envio por vez, com intervalo aleatório, para não parecer disparo em massa
  const p = cadeia.then(async () => {
    const chatId = await resolverChatId(telefone);
    let r;
    try { r = await waha("POST", "/api/sendText", { session: SESSAO, chatId, text: texto }); }
    catch (e) {
      if (/No LID/i.test(e.message)) { chatIds.delete(telefone); throw new Error(`O WhatsApp não reconheceu o número +${telefone} (sem LID). Confira o DDD e o número e se ele tem WhatsApp; se o número é o do próprio chip conectado, mande para outro.`); }
      throw e;
    }
    await pausa(DELAY_MS !== null ? DELAY_MS : 4000 + Math.random() * 5000);
    return r;
  });
  cadeia = p.catch(() => {});
  return p;
}

/* ---------- datas e texto ---------- */
function agoraLocal(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d).map(x => [x.type, x.value]));
  return { data: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour) };
}
const diasEntre = (a, b) => Math.round((Date.UTC(...b.split("-").map((x, i) => i === 1 ? x - 1 : +x)) - Date.UTC(...a.split("-").map((x, i) => i === 1 ? x - 1 : +x))) / 864e5);
const fmtData = s => s ? s.split("-").reverse().join("/") : "";
const fmtDataHora = s => s && s.includes("T") ? `${fmtData(s.slice(0, 10))} às ${s.slice(11, 16)}` : fmtData(s);
const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const dinheiro = c => BRL.format((c || 0) / 100).replace(/ /g, " ");
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const nomeMes = ym => { const [y, m] = ym.split("-"); return `${MESES[+m - 1]}/${y}`; };

/* uma linha que usa um {campo} vazio some inteira da mensagem */
function preencher(modelo, v) {
  return modelo.split("\n").map(l => {
    let vazio = false;
    const o = l.replace(/\{(\w+)\}/g, (_, k) => { const x = v[k]; if (x === undefined || x === null || x === "") { vazio = true; return ""; } return String(x); });
    return vazio ? null : o;
  }).filter(l => l !== null).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ---------- cálculos que espelham o app ---------- */
function splitEqual(c, ids) { const o = {}; const n = ids.length; if (!n) return o; const b = Math.floor(c / n); let r = c - b * n; ids.forEach(id => { o[id] = b + (r > 0 ? 1 : 0); if (r > 0) r--; }); return o; }
function addMonths(ym, k) { const [y, m] = ym.split("-").map(Number); const t = y * 12 + (m - 1) + k; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, "0")}`; }
function sharesDe(d) { const ids = d.dividir && Array.isArray(d.participantes) && d.participantes.length ? d.participantes : (d.pagador ? [d.pagador] : []); return splitEqual(d.valor || 0, ids); }
function primeiraParc(d) { if (d.forma === "credito") return d.primeiraParcela || (d.data ? addMonths(d.data.slice(0, 7), 1) : ""); return d.data ? d.data.slice(0, 7) : ""; }
function mensalDe(despesas) {
  const o = {};
  for (const d of Object.values(despesas || {})) {
    const f = primeiraParc(d); if (!f) continue;
    const n = d.forma === "credito" ? (d.parcelas || 1) : 1;
    const ids = Object.keys(sharesDe(d)); if (!ids.length) continue;
    const parts = splitEqual(d.valor || 0, Array.from({ length: n }, (_, i) => "p" + i));
    for (let i = 0; i < n; i++) {
      const ym = addMonths(f, i); const rot = ids.slice(i % ids.length).concat(ids.slice(0, i % ids.length)); const sh = splitEqual(parts["p" + i], rot);
      ids.forEach(id => { (o[ym] = o[ym] || {})[id] = (o[ym][id] || 0) + sh[id]; });
    }
  }
  return o;
}

/* ---------- o que enviar ---------- */
function destinatarios(dados) {
  const out = [];
  for (const p of Object.values(dados.passageiros || {})) {
    const tel = normalizarTelefone(p.telefone);
    if (!tel || p.lembretes === false) continue;
    if (db.prepare("SELECT 1 FROM wa_optout WHERE telefone = ?").get(tel)) continue;
    out.push({ id: p.id, nome: p.nome || "", tel });
  }
  return out;
}
function variaveisBase(tripNome, dados, p, hoje) {
  const v = dados.viagem || {};
  const nome = v.nome || tripNome;
  const dias = v.inicio ? diasEntre(hoje, v.inicio) : null;
  return {
    nome: (p.nome || "").trim().split(/\s+/)[0] || "viajante",
    viagem: nome, destino: v.destino || "",
    paraDestino: v.destino ? ` para *${v.destino}*` : "",
    periodo: v.inicio ? `${fmtData(v.inicio)}${v.fim ? " a " + fmtData(v.fim) : ""}` : "",
    dias: dias === null ? "" : dias, diasTexto: dias === null ? "" : `${dias} ${dias === 1 ? "dia" : "dias"}`,
  };
}
function mensagemBoasVindas(tripNome, dados, p, modelos, hoje) {
  return preencher(modelos.boasVindas, variaveisBase(tripNome, dados, p, hoje));
}

/* lista tudo que deve sair hoje para a viagem; cada item tem uma chave única por pessoa */
function gerarLembretes(tripNome, dados, hoje, cfg) {
  const itens = []; const mod = cfg.modelos;
  const dest = destinatarios(dados);
  const v = dados.viagem || {};
  const dias = v.inicio ? diasEntre(hoje, v.inicio) : null;
  const mensal = mensalDe(dados.despesas);
  const ym = hoje.slice(0, 7);
  for (const p of dest) {
    const base = variaveisBase(tripNome, dados, p, hoje);
    const add = (tipo, chave, texto) => { if (texto) itens.push({ passageiro: p, tipo, chave, texto }); };
    if (dias !== null && DIAS_CONTAGEM.includes(dias)) add("contagem", `contagem:${dias}`, preencher(mod.contagem, base));
    if (dias === 0) add("partida", "partida", preencher(mod.partida, base));
    for (const h of Object.values(dados.hospedagens || {})) {
      if (h.checkin && diasEntre(hoje, h.checkin) === 1)
        add("hospedagem", `hosp:${h.id}`, preencher(mod.hospedagem, { ...base, local: h.nome, endereco: h.endereco, hora: h.horaIn, reserva: h.reserva }));
    }
    for (const f of Object.values(dados.voos || {})) {
      if (!f.partida || diasEntre(hoje, f.partida.slice(0, 10)) !== 1) continue;
      if (Array.isArray(f.passageiros) && f.passageiros.length && !f.passageiros.includes(p.id)) continue;
      const tem = (f.cartoes || []).some(c => c && (!c.passageiro || c.passageiro === p.id));
      add("voo", `voo:${f.id}`, preencher(mod.voo, { ...base, origem: f.origem, destino: f.destino, numero: f.numero ? `(${f.numero})` : "", partida: fmtDataHora(f.partida), localizador: f.localizador, cartao: tem ? "🎫 Seu cartão de embarque já está no app." : "" }));
    }
    if (Number(hoje.slice(8)) === cfg.diaCobranca) {
      const dev = mensal[ym] && mensal[ym][p.id];
      if (dev && !(dados.pagamentos || {})[`${ym}_${p.id}`]) {
        let falta = 0; for (const [m, row] of Object.entries(mensal)) if (row[p.id] && !(dados.pagamentos || {})[`${m}_${p.id}`]) falta += row[p.id];
        add("pagamento", `pag:${ym}`, preencher(mod.pagamento, { ...base, mes: nomeMes(ym), valor: dinheiro(dev), restante: dinheiro(falta) }));
      }
    }
  }
  return itens;
}

/* ---------- envio com registro ---------- */
function registrar(tid, item) {
  const ja = db.prepare("SELECT * FROM wa_log WHERE trip_id = ? AND passageiro_id = ? AND chave = ?").get(tid, item.passageiro.id, item.chave);
  if (ja && (ja.status === "enviado" || ja.status === "enviando" || ja.tentativas >= 3)) return null;
  if (ja) { db.prepare("UPDATE wa_log SET status = 'enviando', texto = ?, telefone = ?, tentativas = tentativas + 1 WHERE id = ?").run(item.texto, item.passageiro.tel, ja.id); return ja.id; }
  return db.prepare("INSERT INTO wa_log (trip_id, passageiro_id, telefone, tipo, chave, texto, status, tentativas, created_at) VALUES (?,?,?,?,?,?, 'enviando', 1, ?)")
    .run(tid, item.passageiro.id, item.passageiro.tel, item.tipo, item.chave, item.texto, Date.now()).lastInsertRowid;
}
async function despachar(tid, itens) {
  let enviados = 0, falhas = 0, ignorados = 0;
  for (const it of itens) {
    const id = registrar(tid, it);
    if (id === null) { ignorados++; continue; }
    try { await enviarTexto(it.passageiro.tel, it.texto); db.prepare("UPDATE wa_log SET status = 'enviado', erro = NULL WHERE id = ?").run(id); enviados++; }
    catch (e) { db.prepare("UPDATE wa_log SET status = 'erro', erro = ? WHERE id = ?").run(String(e.message).slice(0, 300), id); falhas++; }
  }
  return { enviados, falhas, ignorados };
}

async function enviarBoasVindas(tid, tripNome, dados) {
  const cfg = lerConfig(); const hoje = agoraLocal().data;
  const dest = destinatarios(dados);
  const itens = dest.map(p => ({ passageiro: p, tipo: "boas-vindas", chave: "boas-vindas", texto: mensagemBoasVindas(tripNome, dados, p, cfg.modelos, hoje) }));
  const semTelefone = Object.values(dados.passageiros || {}).filter(p => !normalizarTelefone(p.telefone)).map(p => p.nome || "(sem nome)");
  const ja = itens.filter(i => db.prepare("SELECT 1 FROM wa_log WHERE trip_id = ? AND passageiro_id = ? AND chave = 'boas-vindas' AND (status IN ('enviado','enviando') OR tentativas >= 3)").get(tid, i.passageiro.id)).length;
  const pendentes = itens.length - ja;
  despachar(tid, itens).catch(() => {}); // segue em segundo plano, com intervalo entre as mensagens
  return { enfileiradas: pendentes, jaEnviadas: ja, semTelefone };
}

async function rodarLembretes(agora = new Date()) {
  const cfg = lerConfig(); if (!cfg.ativo || !configurado()) return { pulado: true };
  const { data, hora } = agoraLocal(agora);
  if (hora < cfg.hora) return { pulado: true };
  // cada viagem roda uma vez por dia; uma viagem ativada depois da hora entra na próxima passada
  const marca = tid => db.prepare("SELECT valor FROM settings WHERE chave = ?").get("lembretes_dia:" + tid);
  const viagens = db.prepare("SELECT id, nome FROM trips").all().filter(t => viagemAtiva(t.id) && !(marca(t.id) && marca(t.id).valor === data));
  if (!viagens.length) return { pulado: true };
  const st = await statusSessao();
  if (st.status !== "WORKING") return { pulado: true, motivo: st.status };
  const total = { enviados: 0, falhas: 0, ignorados: 0 };
  for (const t of viagens) {
    db.prepare("INSERT INTO settings (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor").run("lembretes_dia:" + t.id, data);
    const r = await despachar(t.id, gerarLembretes(t.nome, lerDados(t.id), data, cfg));
    for (const k of Object.keys(total)) total[k] += r[k];
  }
  return total;
}

let lerDados = () => ({});
function iniciarAgendador(lerViagem) {
  lerDados = lerViagem;
  db.prepare("UPDATE wa_log SET status = 'erro', erro = 'Interrompido (o app reiniciou)' WHERE status = 'enviando'").run();
  if (process.env.WA_AGENDADOR === "0") return;
  setInterval(() => rodarLembretes().catch(e => console.error("Lembretes:", e.message)), 60e3).unref();
}

/* ---------- rotas ---------- */
function rotas(app, { auth, admin, membro, organizador, lerViagem }) {
  lerDados = lerViagem;
  const log = (where, args, n = 30) => db.prepare(`SELECT id, trip_id, passageiro_id, telefone, tipo, texto, status, erro, created_at FROM wa_log ${where} ORDER BY id DESC LIMIT ${n}`).all(...args)
    .map(r => ({ ...r, telefone: r.telefone.replace(/^(\d{2})(\d+)(\d{4})$/, "+$1 ••••• $3") }));

  app.get("/api/admin/whatsapp", auth, admin, async (req, res) => {
    const c = lerConfig();
    res.json({ sessao: await statusSessao(), ativo: c.ativo, hora: c.hora, diaCobranca: c.diaCobranca, modelos: c.modelos, padroes: MODELOS, log: log("", []) });
  });
  app.put("/api/admin/whatsapp", auth, admin, (req, res) => {
    const r = gravarConfig(req.body || {}); if (r.erro) return res.status(400).json({ erro: r.erro });
    const c = lerConfig(); res.json({ ativo: c.ativo, hora: c.hora, diaCobranca: c.diaCobranca, modelos: c.modelos });
  });
  app.post("/api/admin/whatsapp/conectar", auth, admin, async (req, res) => {
    try { await conectar(); res.json({ sessao: await statusSessao() }); } catch (e) { res.status(502).json({ erro: e.message }); }
  });
  app.post("/api/admin/whatsapp/desconectar", auth, admin, async (req, res) => {
    try { await desconectar(); res.json({ sessao: await statusSessao() }); } catch (e) { res.status(502).json({ erro: e.message }); }
  });
  app.get("/api/admin/whatsapp/qr", auth, admin, async (req, res) => {
    try { const b = await qr(); if (!b) return res.status(404).json({ erro: "O QR code ainda não está disponível." }); res.set("Content-Type", "image/png").send(b); }
    catch (e) { res.status(502).json({ erro: e.message }); }
  });
  app.post("/api/admin/whatsapp/teste", auth, admin, async (req, res) => {
    const tel = normalizarTelefone(req.body && req.body.telefone);
    if (!tel) return res.status(400).json({ erro: "Telefone inválido. Use DDD + número." });
    try { await enviarTexto(tel, "✅ Teste do app Viagens: o WhatsApp está conectado e funcionando."); res.json({ ok: true }); }
    catch (e) { res.status(502).json({ erro: "Não foi possível enviar: " + e.message }); }
  });

  app.get("/api/trips/:tid/lembretes", auth, membro, organizador, async (req, res) => {
    const dados = lerViagem(req.params.tid);
    const ps = Object.values(dados.passageiros || {});
    const st = await statusSessao();
    res.json({
      ativo: viagemAtiva(req.params.tid), whatsappPronto: st.status === "WORKING", statusWhatsapp: st.status, adminAtivo: lerConfig().ativo,
      passageiros: { total: ps.length, comTelefone: ps.filter(p => normalizarTelefone(p.telefone)).length, semLembretes: ps.filter(p => p.lembretes === false).length },
      boasVindasEnviadas: db.prepare("SELECT COUNT(*) n FROM wa_log WHERE trip_id = ? AND chave = 'boas-vindas' AND status = 'enviado'").get(req.params.tid).n,
      log: log("WHERE trip_id = ?", [req.params.tid], 40),
    });
  });
  app.put("/api/trips/:tid/lembretes", auth, membro, organizador, (req, res) => {
    ativarViagem(req.params.tid, !!(req.body && req.body.ativo)); res.json({ ativo: viagemAtiva(req.params.tid) });
  });
  app.post("/api/trips/:tid/lembretes/boas-vindas", auth, membro, organizador, async (req, res) => {
    const st = await statusSessao();
    if (st.status !== "WORKING") return res.status(409).json({ erro: "O WhatsApp ainda não está conectado. Peça ao administrador para conectar em Configurações." });
    const t = db.prepare("SELECT nome FROM trips WHERE id = ?").get(req.params.tid);
    res.json(await enviarBoasVindas(req.params.tid, t.nome, lerViagem(req.params.tid)));
  });

  /* respostas dos participantes (PARAR / VOLTAR), enviadas pelo WAHA */
  app.post("/api/wa/webhook", async (req, res) => {
    const esperado = process.env.WA_HOOK_KEY || "";
    const k = String(req.query.k || "");
    const ok = esperado.length >= 16 && k.length === esperado.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(esperado));
    if (!ok) return res.status(401).json({ erro: "Não autorizado." });
    res.json({ ok: true });
    const ev = req.body || {}; const m = ev.payload || {};
    if (ev.event !== "message" || m.fromMe || typeof m.from !== "string" || !m.from.endsWith("@c.us")) return;
    const tel = m.from.replace(/@.*/, ""); const txt = String(m.body || "").trim().toUpperCase();
    try {
      if (["PARAR", "SAIR", "STOP", "CANCELAR"].includes(txt)) {
        db.prepare("INSERT OR IGNORE INTO wa_optout (telefone, created_at) VALUES (?, ?)").run(tel, Date.now());
        await enviarTexto(tel, "Tudo bem, você não receberá mais avisos da viagem por aqui. Para voltar a receber, responda *VOLTAR*.");
      } else if (["VOLTAR", "ATIVAR"].includes(txt)) {
        db.prepare("DELETE FROM wa_optout WHERE telefone = ?").run(tel);
        await enviarTexto(tel, "Pronto, você voltou a receber os avisos da viagem. ✈️");
      }
    } catch { /* sem resposta não é crítico */ }
  });
}

module.exports = { rotas, iniciarAgendador, rodarLembretes, gerarLembretes, preencher, normalizarTelefone, mensagemBoasVindas, lerConfig, MODELOS, agoraLocal };
