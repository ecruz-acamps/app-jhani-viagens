"use strict";
/* Cloudflare Tunnel rodando dentro do próprio container do app.
   O token fica no banco (tabela settings) e só o administrador mexe nele. */
const { spawn } = require("child_process");
const { db } = require("./db");

const BIN = process.env.CLOUDFLARED_BIN || "cloudflared";
const CHAVE = "cloudflare_tunnel_token";

const estado = { rodando: false, conectado: false, erro: null, desde: null, log: [] };
let proc = null, desejado = null, timer = null, encerrando = false;

const lerToken = () => { const r = db.prepare("SELECT valor FROM settings WHERE chave = ?").get(CHAVE); return r ? r.valor : null; };
const gravarToken = t => db.prepare("INSERT INTO settings (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor").run(CHAVE, t);
const apagarToken = () => db.prepare("DELETE FROM settings WHERE chave = ?").run(CHAVE);

function registrar(linha) {
  const l = String(linha).replace(/eyJ[A-Za-z0-9+/=_-]{20,}/g, "***").trim();
  if (!l) return;
  estado.log.push(l);
  if (estado.log.length > 50) estado.log.splice(0, estado.log.length - 50);
  if (/Registered tunnel connection/i.test(l)) { estado.conectado = true; estado.erro = null; }
  if (/Unauthorized|invalid token|provided tunnel token is not valid/i.test(l)) estado.erro = "A Cloudflare recusou o token. Confira se copiou o token inteiro.";
}

function subir() {
  clearTimeout(timer); timer = null;
  if (!desejado || proc) return;
  estado.rodando = true; estado.conectado = false; estado.desde = Date.now();
  let p;
  try {
    p = spawn(BIN, ["tunnel", "--no-autoupdate", "run"], { env: { ...process.env, TUNNEL_TOKEN: desejado }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) { estado.rodando = false; estado.erro = e.message; return; }
  proc = p;
  const ler = s => { let buf = ""; s.on("data", d => { buf += d; const ls = buf.split("\n"); buf = ls.pop(); ls.forEach(registrar); }); };
  ler(p.stdout); ler(p.stderr);
  p.on("error", e => {
    if (proc === p) proc = null;
    estado.rodando = false;
    estado.erro = e.code === "ENOENT" ? "O cloudflared não está instalado no container. Atualize o app com ./instalador.sh atualizar." : e.message;
  });
  p.on("exit", code => {
    if (proc === p) proc = null;
    estado.rodando = false; estado.conectado = false;
    if (encerrando || !desejado) return;
    if (code !== null && code !== 0 && !estado.erro) estado.erro = `O túnel parou (código ${code}). Tentando de novo...`;
    if (estado.erro && /não está instalado/.test(estado.erro)) return;
    timer = setTimeout(subir, 10e3); timer.unref && timer.unref();
  });
}

function parar() {
  desejado = null; clearTimeout(timer); timer = null;
  if (proc) { const p = proc; proc = null; p.kill("SIGTERM"); setTimeout(() => { try { p.kill("SIGKILL"); } catch {} }, 5e3).unref(); }
  estado.rodando = false; estado.conectado = false;
}

function iniciar(token) {
  parar();
  estado.erro = null; estado.log = [];
  desejado = token;
  subir();
}

/* aceita o token puro ou o comando inteiro que a Cloudflare mostra */
function extrairToken(txt) {
  if (typeof txt !== "string") return null;
  const m = txt.match(/eyJ[A-Za-z0-9+/=_-]{20,}/);
  return m ? m[0] : null;
}

function salvar(texto) {
  const t = extrairToken(texto);
  if (!t) return { erro: "Não encontrei o token. Cole o token do túnel (começa com eyJ) ou o comando inteiro que a Cloudflare mostra." };
  gravarToken(t); iniciar(t);
  return { ok: true };
}
function remover() { apagarToken(); parar(); estado.erro = null; estado.log = []; }

function status() {
  const t = lerToken();
  return {
    configurado: !!t,
    final: t ? t.slice(-6) : null,
    rodando: estado.rodando, conectado: estado.conectado, erro: estado.erro, desde: estado.desde,
    log: estado.log.slice(-20),
  };
}

function aoIniciar() { const t = lerToken(); if (t && process.env.TUNEL_DESLIGADO !== "1") iniciar(t); }
for (const s of ["SIGTERM", "SIGINT"]) process.once(s, () => { encerrando = true; parar(); process.exit(0); });

module.exports = { salvar, remover, status, aoIniciar, extrairToken, parar };
