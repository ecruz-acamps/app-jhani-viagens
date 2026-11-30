"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"); const os = require("os"); const path = require("path");
const { execFileSync, spawn } = require("child_process");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viagens-upd-"));
const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "push.negotiate=false", ...a], { cwd, encoding: "utf8" }).trim();
const origem = path.join(tmp, "origem.git"), dir = path.join(tmp, "projeto"), outro = path.join(tmp, "outro");
g(tmp, "init", "-q", "--bare", "-b", "main", origem);
g(tmp, "clone", "-q", origem, dir); fs.writeFileSync(path.join(dir, "a.txt"), "1"); fs.mkdirSync(path.join(dir, "data"));
g(dir, "add", "a.txt"); g(dir, "commit", "-qm", "primeira versão"); g(dir, "push", "-q", "-u", "origin", "HEAD:main");
g(tmp, "clone", "-q", origem, outro);
const novoCommit = msg => { fs.writeFileSync(path.join(outro, "a.txt"), msg); g(outro, "add", "a.txt"); g(outro, "commit", "-qm", msg); g(outro, "push", "-q", "origin", "HEAD:main"); };

const logDocker = path.join(tmp, "docker.log"), falhaBuild = path.join(tmp, "falha-build");
const dockerFalso = path.join(tmp, "docker");
fs.writeFileSync(dockerFalso, `#!/bin/sh\necho "$@" >> "${logDocker}"\ncase "$*" in\n *"exec -T app node server/backup.js"*) echo backups/viagens-x.db;;\n *"build app"*) [ -f "${falhaBuild}" ] && { echo boom >&2; exit 1; };;\n inspect*) echo healthy;;\nesac\nexit 0\n`, { mode: 0o755 });

process.env.DATA_DIR = fs.mkdtempSync(path.join(tmp, "dados-"));
process.env.ADMIN_USER = "erick"; process.env.ADMIN_PASSWORD = "segredo123";
const KEY = "chave-do-atualizador-123456";
let upd, updUrl, server, base;
test.before(async () => {
  const porta = 40000 + Math.floor(Math.random() * 10000);
  upd = spawn(process.execPath, [path.join(__dirname, "..", "updater", "server.js")], { env: { ...process.env, PORT: String(porta), ATUALIZADOR_KEY: KEY, PROJETO_DIR: dir, DOCKER_BIN: dockerFalso, ESPERA_SAUDE_MS: "5000" }, stdio: "ignore" });
  updUrl = `http://127.0.0.1:${porta}`;
  for (let i = 0; i < 40; i++) { try { await fetch(updUrl + "/estado"); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  process.env.ATUALIZADOR_URL = updUrl; process.env.ATUALIZADOR_KEY = KEY;
  const { createApp } = require("../server/index.js");
  server = createApp().listen(0); await new Promise(r => server.once("listening", r)); base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => { upd.kill(); server.close(); });

const upd_ = async (m, u, key = KEY) => { const r = await fetch(updUrl + u, { method: m, headers: { Authorization: "Bearer " + key } }); return { status: r.status, body: await r.json() }; };
const espera = async (cond, ms = 15000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await cond(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } return v; };
const cmds = () => (fs.existsSync(logDocker) ? fs.readFileSync(logDocker, "utf8").trim().split("\n") : []);

test("o atualizador exige a chave", async () => {
  assert.equal((await upd_("GET", "/estado", "errada-errada-errada-errada")).status, 401);
  assert.equal((await fetch(updUrl + "/estado")).status, 401);
  assert.equal((await upd_("GET", "/estado")).status, 200);
});

test("verifica, faz backup, atualiza e reinicia, nesta ordem", async () => {
  let v = (await upd_("POST", "/verificar")).body;
  assert.equal(v.atrasados, 0); assert.equal(v.atual.assunto, "primeira versão");
  novoCommit("segunda versão"); novoCommit("terceira versão");
  v = (await upd_("POST", "/verificar")).body;
  assert.equal(v.atrasados, 2); assert.match(v.novidades.join("\n"), /terceira versão/);

  assert.equal((await upd_("POST", "/aplicar")).status, 202);
  const fim = await espera(async () => { const e = (await upd_("GET", "/estado")).body; return e.fase !== "atualizando" && e; });
  assert.equal(fim.fase, "concluido", JSON.stringify(fim));
  assert.equal(g(dir, "log", "-1", "--format=%s"), "terceira versão");
  const c = cmds(); const i = k => c.findIndex(x => x.includes(k));
  assert.ok(i("exec -T app node server/backup.js") >= 0 && i("exec -T app node server/backup.js") < i("build app") && i("build app") < i("up -d --no-deps app"), c.join("\n"));
  assert.ok(!c.some(x => /up .*atualizador$/.test(x)), "não recria a si mesmo");
  assert.equal((await upd_("POST", "/verificar")).body.atrasados, 0);
});

test("se a construção falha, volta ao código anterior e não mexe no app", async () => {
  novoCommit("versão quebrada"); fs.writeFileSync(falhaBuild, "1"); fs.writeFileSync(logDocker, "");
  await upd_("POST", "/aplicar");
  const fim = await espera(async () => { const e = (await upd_("GET", "/estado")).body; return e.fase !== "atualizando" && e; });
  assert.equal(fim.fase, "erro"); assert.match(fim.erro, /anterior/);
  assert.equal(g(dir, "log", "-1", "--format=%s"), "terceira versão");
  assert.ok(!cmds().some(x => x.includes("up -d")), "o app antigo continua rodando");
  fs.rmSync(falhaBuild);
});

test("recusa quando há arquivo alterado à mão no servidor", async () => {
  fs.writeFileSync(path.join(dir, "a.txt"), "editado à mão");
  await upd_("POST", "/aplicar");
  const fim = await espera(async () => { const e = (await upd_("GET", "/estado")).body; return e.fase !== "atualizando" && e; });
  assert.equal(fim.fase, "erro"); assert.match(fim.erro, /alterados à mão/);
  g(dir, "checkout", "--", "a.txt");
});

test("pelo app: só administrador, com a senha, chega ao atualizador", async () => {
  const cli = () => { let ck = ""; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { ...(ck ? { cookie: ck } : {}), ...(b ? { "content-type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get("set-cookie"); if (sc) ck = sc.split(";")[0]; return { status: r.status, body: await r.json() }; }; };
  const adm = cli(); await adm("POST", "/login", { username: "erick", password: "segredo123" });
  const t = (await adm("POST", "/trips", { nome: "X" })).body.id;
  await adm("POST", `/trips/${t}/membros`, { username: "bia", nome: "Bia", senha: "temp1234" });
  const bia = cli(); await bia("POST", "/login", { username: "bia", password: "temp1234" });
  for (const [m, u] of [["GET", "/admin/atualizacao"], ["POST", "/admin/atualizacao/verificar"], ["POST", "/admin/atualizacao/aplicar"]]) assert.equal((await bia(m, u, m === "POST" ? { senha: "temp1234" } : undefined)).status, 403);

  const e = (await adm("GET", "/admin/atualizacao")).body;
  assert.equal(e.instalado, true); assert.equal(e.atual.assunto, "terceira versão");
  assert.ok(!JSON.stringify(e).includes(KEY));
  novoCommit("quarta versão");
  assert.equal((await adm("POST", "/admin/atualizacao/verificar")).body.atrasados, 2);
  assert.equal((await adm("POST", "/admin/atualizacao/aplicar", { senha: "errada" })).status, 403);
  assert.equal((await adm("POST", "/admin/atualizacao/aplicar")).status, 403);
  assert.equal((await adm("POST", "/admin/atualizacao/aplicar", { senha: "segredo123" })).status, 202);
  const fim = await espera(async () => { const x = (await adm("GET", "/admin/atualizacao")).body; return x.fase !== "atualizando" && x; });
  assert.equal(fim.fase, "concluido"); assert.equal(g(dir, "log", "-1", "--format=%s"), "quarta versão");
});
