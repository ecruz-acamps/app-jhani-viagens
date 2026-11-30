"use strict";
/* Atualizador do app Viagens.
   Roda em um container próprio (o único com acesso ao Docker). Só o app fala com ele, pela rede interna
   do Docker e com uma chave secreta. Ele executa SEMPRE as mesmas ações, sem receber comandos de fora:
   verificar o GitHub, fazer backup, puxar o código novo, reconstruir e reiniciar o app, e voltar atrás
   se a versão nova não subir. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const DIR = process.env.PROJETO_DIR || "";
const KEY = process.env.ATUALIZADOR_KEY || "";
const PORT = Number(process.env.PORT || 4013);
const DOCKER = process.env.DOCKER_BIN || "docker";
const GIT = process.env.GIT_BIN || "git";
const ESPERA_SAUDE_MS = Number(process.env.ESPERA_SAUDE_MS || 120e3);
const ARQ_ESTADO = path.join(DIR, "data", ".atualizador.json");

if (!DIR || !fs.existsSync(path.join(DIR, ".git"))) { console.error("PROJETO_DIR inválido: a pasta do projeto precisa estar montada, com o .git."); process.exit(1); }
if (KEY.length < 16) { console.error("ATUALIZADOR_KEY ausente ou curta."); process.exit(1); }

const dono = fs.statSync(DIR); // git roda como o dono da pasta, para não deixar arquivos de root no repositório
const comoDono = process.getuid && process.getuid() === 0 && dono.uid !== 0 ? { uid: dono.uid, gid: dono.gid } : {};

/* ---------- estado ---------- */
let estado = { fase: "ocioso", passos: [], log: [], inicio: null, fim: null, de: null, para: null, erro: null };
let info = { verificadoEm: null, erroVerificacao: null, atual: null, atrasados: 0, novidades: [] };
try { const e = JSON.parse(fs.readFileSync(ARQ_ESTADO, "utf8")); estado = e; if (estado.fase === "atualizando") { estado.fase = "erro"; estado.erro = "A atualização foi interrompida. Confira o app e rode ./instalador.sh atualizar se precisar."; } } catch { /* primeira vez */ }
function salvar() { try { fs.writeFileSync(ARQ_ESTADO, JSON.stringify(estado)); } catch { /* sem permissão não é crítico */ } }
function linha(t) { for (const l of String(t).split("\n")) if (l.trim()) { estado.log.push(l.slice(0, 400)); } if (estado.log.length > 300) estado.log.splice(0, estado.log.length - 300); }
function passo(t) { estado.passos.push(t); linha("▶ " + t); salvar(); }

/* ---------- execução de comandos ---------- */
function rodar(cmd, args, { dono: comoGit = false, mostrar = true, timeout = 15 * 60e3 } = {}) {
  return new Promise(resolve => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", HOME: "/tmp" };
    let p; try { p = spawn(cmd, args, { cwd: DIR, env, ...(comoGit ? comoDono : {}) }); } catch (e) { return resolve({ code: 127, out: e.message }); }
    let out = ""; const t = setTimeout(() => p.kill("SIGKILL"), timeout);
    const ler = d => { out += d; if (mostrar) linha(d); };
    p.stdout.on("data", ler); p.stderr.on("data", ler);
    p.on("error", e => { clearTimeout(t); resolve({ code: 127, out: e.message }); });
    p.on("close", code => { clearTimeout(t); resolve({ code, out }); });
  });
}
const git = (args, o) => rodar(GIT, ["-c", "safe.directory=*", ...args], { dono: true, ...o });

/* mesmos perfis que o ./instalador.sh usa */
function perfis() {
  let env = ""; try { env = fs.readFileSync(path.join(DIR, ".env"), "utf8"); } catch { /* sem .env */ }
  const tem = k => new RegExp(`^${k}=.+`, "m").test(env);
  const ps = ["atualizador"]; const servicos = ["app"];
  if (tem("TUNNEL_TOKEN")) { ps.push("tunel"); servicos.push("cloudflared"); }
  if (tem("WAHA_URL")) { ps.push("whatsapp"); servicos.push("waha"); }
  return { flags: ps.flatMap(p => ["--profile", p]), servicos };
}
const compose = (args, o) => rodar(DOCKER, ["compose", ...perfis().flags, ...args], o);

/* ---------- versão ---------- */
async function lerVersao(ref) {
  const r = await git(["log", "-1", "--format=%H|%h|%cI|%s", ref], { mostrar: false });
  if (r.code !== 0) return null;
  const [completo, curto, data, ...resto] = r.out.trim().split("|");
  return { commit: curto, completo, data, assunto: resto.join("|") };
}
async function remoto() {
  const u = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { mostrar: false });
  if (u.code === 0) return u.out.trim();
  const b = await git(["rev-parse", "--abbrev-ref", "HEAD"], { mostrar: false });
  return "origin/" + b.out.trim();
}
async function verificar() {
  info = { verificadoEm: Date.now(), erroVerificacao: null, atual: await lerVersao("HEAD"), atrasados: 0, novidades: [] };
  const f = await git(["fetch", "--quiet", "origin"], { mostrar: false });
  if (f.code !== 0) { info.erroVerificacao = "Não consegui falar com o GitHub: " + f.out.trim().split("\n").slice(-1)[0]; return info; }
  const rem = await remoto();
  const n = await git(["rev-list", "--count", `HEAD..${rem}`], { mostrar: false });
  info.atrasados = n.code === 0 ? Number(n.out.trim()) || 0 : 0;
  if (info.atrasados) {
    const l = await git(["log", "--format=%h %s", "-n", "20", `HEAD..${rem}`], { mostrar: false });
    info.novidades = l.out.trim().split("\n").filter(Boolean);
    info.disponivel = await lerVersao(rem);
  }
  return info;
}

/* ---------- atualização ---------- */
async function esperarSaude() {
  const ate = Date.now() + ESPERA_SAUDE_MS;
  while (Date.now() < ate) {
    const r = await rodar(DOCKER, ["inspect", "-f", "{{.State.Health.Status}}", "viagens"], { mostrar: false });
    if (r.code === 0 && r.out.trim() === "healthy") return true;
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}
async function subir() { return compose(["up", "-d", "--no-deps", ...perfis().servicos]); }

async function atualizar() {
  const falha = async msg => { estado.fase = "erro"; estado.erro = msg; estado.fim = Date.now(); linha("✖ " + msg); salvar(); };
  try {
    passo("Conferindo o repositório");
    const sujo = await git(["status", "--porcelain", "--untracked-files=no"], { mostrar: false });
    const mud = sujo.out.split("\n").filter(Boolean).map(l => l.slice(3));
    if (mud.some(f => f !== "docker-compose.yml")) return falha("Há arquivos alterados à mão no servidor (" + mud.join(", ") + "). Resolva por lá com git, depois tente de novo.");
    if (mud.length) await git(["checkout", "--", "docker-compose.yml"]);
    const v = await verificar();
    if (v.erroVerificacao) return falha(v.erroVerificacao);
    if (!v.atrasados) { estado.fase = "concluido"; estado.fim = Date.now(); estado.para = estado.de; linha("Já está na versão mais recente."); salvar(); return; }
    const antes = await lerVersao("HEAD"); estado.de = antes.completo;

    passo("Fazendo backup do banco de dados");
    const b = await compose(["exec", "-T", "app", "node", "server/backup.js"]);
    if (b.code !== 0) return falha("O backup falhou, então não atualizei nada. Seus dados estão intactos.");

    passo("Baixando o código novo do GitHub");
    const m = await git(["merge", "--ff-only", await remoto()]);
    if (m.code !== 0) return falha("Não consegui puxar o código novo (git merge --ff-only falhou).");
    const depois = await lerVersao("HEAD"); estado.para = depois.completo;
    const desfazer = async () => { await git(["reset", "--hard", antes.completo]); };

    passo("Reconstruindo o app (pode levar alguns minutos)");
    const c = await compose(["build", "app"]);
    if (c.code !== 0) { await desfazer(); return falha("A construção da versão nova falhou. O app continua na versão anterior, sem interrupção."); }

    passo("Reiniciando o app");
    const u = await subir();
    const ok = u.code === 0 && await esperarSaude();
    if (!ok) {
      passo("A versão nova não subiu. Voltando para a anterior");
      await desfazer(); await compose(["build", "app"]); await subir();
      const volta = await esperarSaude();
      return falha(volta ? "A versão nova não subiu e voltei para a anterior. Veja o registro abaixo." : "A versão nova não subiu e a anterior também não respondeu. Entre no servidor e rode ./instalador.sh logs.");
    }

    // se o próprio atualizador mudou, recria por um container auxiliar (ele não pode se recriar de dentro)
    const mudou = await git(["diff", "--name-only", antes.completo, depois.completo], { mostrar: false });
    const reciclar = mudou.out.split("\n").some(f => f.startsWith("updater/"));
    passo("Pronto: app atualizado");
    estado.fase = "concluido"; estado.fim = Date.now(); salvar();
    if (reciclar) {
      linha("O atualizador também mudou; ele vai reiniciar em instantes.");
      salvar();
      const img = process.env.ATUALIZADOR_IMAGEM || "viagens-atualizador:local";
      const cmd = `sleep 3; docker compose ${perfis().flags.join(" ")} up -d --build --no-deps atualizador`;
      await rodar(DOCKER, ["run", "-d", "--rm", "--entrypoint", "sh", "-v", "/var/run/docker.sock:/var/run/docker.sock", "-v", `${DIR}:${DIR}`, "-w", DIR, img, "-c", cmd], { mostrar: false });
    }
  } catch (e) { await falha("Erro inesperado: " + e.message); }
}

/* ---------- API interna ---------- */
const autorizado = req => {
  const h = String(req.headers.authorization || ""); const t = h.startsWith("Bearer ") ? h.slice(7) : "";
  return t.length === KEY.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(KEY));
};
const json = (res, code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
const publico = () => ({ ...estado, ...info, ocupado: estado.fase === "atualizando" });

const server = http.createServer(async (req, res) => {
  if (!autorizado(req)) return json(res, 401, { erro: "Não autorizado." });
  try {
    if (req.method === "GET" && req.url === "/estado") { if (!info.verificadoEm) info.atual = await lerVersao("HEAD"); return json(res, 200, publico()); }
    if (req.method === "POST" && req.url === "/verificar") { if (estado.fase === "atualizando") return json(res, 200, publico()); await verificar(); return json(res, 200, publico()); }
    if (req.method === "POST" && req.url === "/aplicar") {
      if (estado.fase === "atualizando") return json(res, 409, { erro: "Já existe uma atualização em andamento." });
      estado = { fase: "atualizando", passos: [], log: [], inicio: Date.now(), fim: null, de: null, para: null, erro: null }; salvar();
      atualizar(); return json(res, 202, publico());
    }
    json(res, 404, { erro: "Rota não encontrada." });
  } catch (e) { json(res, 500, { erro: e.message }); }
});
server.listen(PORT, () => console.log(`Atualizador na porta ${PORT}, projeto em ${DIR}`));
