"use strict";
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const { db, FILES_DIR } = require("./db");
const { filtrarParaParticipante, arquivosVisiveis } = require("./permissoes");
const tunel = require("./tunel");
const lembretes = require("./lembretes");
const atualizacao = require("./atualizacao");

const PORT = Number(process.env.PORT || 4012);
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 60);
const COLS = new Set(["viagem", "passageiros", "hospedagens", "voos", "despesas", "pagamentos", "roteiro"]);
const ID_RE = /^[A-Za-z0-9_\-:.]{1,80}$/;
const MAX_FILE = 20 * 1024 * 1024;

const uid = () => crypto.randomBytes(10).toString("hex");
const now = () => Date.now();

/* ---------- usuário administrador inicial ---------- */
function garantirAdmin() {
  const n = db.prepare("SELECT COUNT(*) n FROM users").get().n;
  const u = process.env.ADMIN_USER, p = process.env.ADMIN_PASSWORD;
  if (n === 0 && u && p) {
    db.prepare("INSERT INTO users (id, username, nome, pass_hash, is_admin, must_change, created_at) VALUES (?,?,?,?,1,0,?)")
      .run(uid(), u, process.env.ADMIN_NAME || u, bcrypt.hashSync(p, 10), now());
    console.log(`Administrador "${u}" criado.`);
  }
}

/* ---------- sessão ---------- */
function criarSessao(req, res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)").run(token, userId, now() + SESSION_DAYS * 864e5);
  res.cookie("sid", token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: SESSION_DAYS * 864e5, path: "/" });
}
function auth(req, res, next) {
  const t = req.cookies && req.cookies.sid;
  if (!t) return res.status(401).json({ erro: "Faça login." });
  const row = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?").get(t, now());
  if (!row) return res.status(401).json({ erro: "Sessão expirada. Faça login de novo." });
  req.user = row; req.token = t;
  next();
}
function membro(req, res, next) {
  const m = db.prepare("SELECT * FROM members WHERE trip_id = ? AND user_id = ?").get(req.params.tid, req.user.id);
  if (!m && !req.user.is_admin) return res.status(404).json({ erro: "Viagem não encontrada." });
  if (!db.prepare("SELECT 1 FROM trips WHERE id = ?").get(req.params.tid)) return res.status(404).json({ erro: "Viagem não encontrada." });
  req.membro = m || { role: "organizador", passageiro_id: null, trip_id: req.params.tid, user_id: req.user.id };
  next();
}
function admin(req, res, next) {
  if (!req.user.is_admin) return res.status(403).json({ erro: "Só o administrador pode fazer isso." });
  next();
}
function organizador(req, res, next) {
  if (req.membro.role !== "organizador") return res.status(403).json({ erro: "Só o organizador da viagem pode fazer isso." });
  next();
}

/* limite simples de tentativas de login */
const tentativas = new Map();
function bloqueado(chave) {
  const t = tentativas.get(chave);
  return t && t.n >= 8 && now() - t.em < 15 * 60e3;
}
function falhou(chave) {
  const t = tentativas.get(chave);
  if (!t || now() - t.em > 15 * 60e3) tentativas.set(chave, { n: 1, em: now() });
  else t.n++;
}

/* ---------- dados da viagem ---------- */
function lerViagem(tid) {
  const out = { viagem: {} };
  for (const c of COLS) if (c !== "viagem") out[c] = {};
  for (const r of db.prepare("SELECT col, id, data FROM docs WHERE trip_id = ?").all(tid)) {
    const d = JSON.parse(r.data);
    if (r.col === "viagem") { if (r.id === "info") out.viagem = d; }
    else out[r.col][r.id] = { ...d, id: r.id };
  }
  return out;
}
const putDoc = db.prepare(`INSERT INTO docs (trip_id, col, id, data, updated_at) VALUES (?,?,?,?,?)
  ON CONFLICT(trip_id, col, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`);

function validarSenha(s) {
  if (typeof s !== "string" || s.length < 6) return "A senha precisa ter pelo menos 6 caracteres.";
  if (s.length > 200) return "Senha longa demais.";
  return null;
}
function validarUsuario(s) {
  if (typeof s !== "string" || !/^[a-zA-Z0-9._-]{3,40}$/.test(s)) return "Usuário deve ter de 3 a 40 letras, números, ponto, hífen ou sublinhado, sem espaços.";
  return null;
}

/* ---------- app ---------- */
function createApp() {
  garantirAdmin();
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback, linklocal, uniquelocal");
  app.use(cookieParser());
  app.use(express.json({ limit: "5mb" }));
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "same-origin");
    res.set("X-Frame-Options", "DENY");
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    next();
  });

  app.get("/api/saude", (req, res) => res.json({ ok: true }));

  app.post("/api/login", async (req, res) => {
    const { username, password } = req.body || {};
    const chave = String(username || "").toLowerCase() + "|" + req.ip;
    if (bloqueado(chave)) return res.status(429).json({ erro: "Muitas tentativas. Espere 15 minutos." });
    const u = db.prepare("SELECT * FROM users WHERE username = ?").get(String(username || ""));
    if (!u || !(await bcrypt.compare(String(password || ""), u.pass_hash))) {
      falhou(chave);
      return res.status(401).json({ erro: "Usuário ou senha incorretos." });
    }
    tentativas.delete(chave);
    criarSessao(req, res, u.id);
    res.json({ ok: true });
  });

  app.post("/api/logout", auth, (req, res) => {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(req.token);
    res.clearCookie("sid", { path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/me", auth, (req, res) => {
    const u = req.user;
    const trips = u.is_admin
      ? db.prepare(`SELECT t.id, t.nome, COALESCE(m.role,'organizador') role, m.passageiro_id FROM trips t
                    LEFT JOIN members m ON m.trip_id = t.id AND m.user_id = ? ORDER BY t.created_at DESC`).all(u.id)
      : db.prepare(`SELECT t.id, t.nome, m.role, m.passageiro_id FROM members m JOIN trips t ON t.id = m.trip_id
                    WHERE m.user_id = ? ORDER BY t.created_at DESC`).all(u.id);
    res.json({ user: { id: u.id, username: u.username, nome: u.nome, is_admin: !!u.is_admin, must_change: !!u.must_change }, trips });
  });

  app.post("/api/me/senha", auth, async (req, res) => {
    const { atual, nova } = req.body || {};
    if (!(await bcrypt.compare(String(atual || ""), req.user.pass_hash))) return res.status(400).json({ erro: "A senha atual está incorreta." });
    const e = validarSenha(nova); if (e) return res.status(400).json({ erro: e });
    db.prepare("UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?").run(bcrypt.hashSync(nova, 10), req.user.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token <> ?").run(req.user.id, req.token);
    res.json({ ok: true });
  });

  /* viagens */
  app.post("/api/trips", auth, (req, res) => {
    if (!req.user.is_admin) return res.status(403).json({ erro: "Só o administrador cria viagens." });
    const nome = String((req.body || {}).nome || "").trim().slice(0, 120);
    if (!nome) return res.status(400).json({ erro: "Informe o nome da viagem." });
    const id = uid();
    db.transaction(() => {
      db.prepare("INSERT INTO trips (id, nome, created_by, created_at) VALUES (?,?,?,?)").run(id, nome, req.user.id, now());
      db.prepare("INSERT INTO members (trip_id, user_id, role) VALUES (?,?,'organizador')").run(id, req.user.id);
      putDoc.run(id, "viagem", "info", JSON.stringify({ nome }), now());
    })();
    res.json({ id, nome });
  });

  app.delete("/api/trips/:tid", auth, membro, organizador, (req, res) => {
    if (!req.user.is_admin) return res.status(403).json({ erro: "Só o administrador exclui viagens." });
    const ids = db.prepare("SELECT id FROM files WHERE trip_id = ?").all(req.params.tid).map(r => r.id);
    db.prepare("DELETE FROM trips WHERE id = ?").run(req.params.tid);
    ids.forEach(f => fs.rm(path.join(FILES_DIR, f), () => {}));
    res.json({ ok: true });
  });

  app.get("/api/trips/:tid/data", auth, membro, (req, res) => {
    const dados = lerViagem(req.params.tid);
    const m = req.membro;
    res.json({ role: m.role, passageiro_id: m.passageiro_id || null,
      ...(m.role === "organizador" ? dados : filtrarParaParticipante(dados, m.passageiro_id)) });
  });

  app.put("/api/trips/:tid/docs/:col/:id", auth, membro, organizador, (req, res) => {
    const { col, id } = req.params;
    if (!COLS.has(col) || !ID_RE.test(id)) return res.status(400).json({ erro: "Registro inválido." });
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return res.status(400).json({ erro: "Dados inválidos." });
    delete body.id;
    const json = JSON.stringify(body);
    if (json.length > 200000) return res.status(413).json({ erro: "Registro grande demais." });
    putDoc.run(req.params.tid, col, id, json, now());
    if (col === "viagem" && id === "info" && body.nome) db.prepare("UPDATE trips SET nome = ? WHERE id = ?").run(String(body.nome).slice(0, 120), req.params.tid);
    res.json({ ok: true });
  });

  app.delete("/api/trips/:tid/docs/:col/:id", auth, membro, organizador, (req, res) => {
    const { col, id } = req.params;
    if (!COLS.has(col) || !ID_RE.test(id)) return res.status(400).json({ erro: "Registro inválido." });
    db.prepare("DELETE FROM docs WHERE trip_id = ? AND col = ? AND id = ?").run(req.params.tid, col, id);
    res.json({ ok: true });
  });

  /* importação em lote (app antigo) */
  app.post("/api/trips/:tid/importar", auth, membro, organizador, (req, res) => {
    const b = req.body || {}; let n = 0;
    db.transaction(() => {
      if (b.viagem && typeof b.viagem === "object") { putDoc.run(req.params.tid, "viagem", "info", JSON.stringify(b.viagem), now()); n++; }
      for (const c of COLS) {
        if (c === "viagem" || !b[c] || typeof b[c] !== "object") continue;
        for (const [id, d] of Object.entries(b[c])) {
          if (!ID_RE.test(id) || !d || typeof d !== "object") continue;
          const x = { ...d }; delete x.id;
          putDoc.run(req.params.tid, c, id, JSON.stringify(x), now()); n++;
        }
      }
    })();
    res.json({ ok: true, registros: n });
  });

  /* participantes com login */
  app.get("/api/trips/:tid/membros", auth, membro, organizador, (req, res) => {
    res.json(db.prepare(`SELECT u.id, u.username, u.nome, m.role, m.passageiro_id, u.must_change FROM members m
      JOIN users u ON u.id = m.user_id WHERE m.trip_id = ? ORDER BY m.role DESC, u.nome`).all(req.params.tid));
  });

  app.post("/api/trips/:tid/membros", auth, membro, organizador, (req, res) => {
    const { username, nome, senha, passageiro_id, role } = req.body || {};
    const papel = role === "organizador" ? "organizador" : "participante";
    let e = validarUsuario(username); if (e) return res.status(400).json({ erro: e });
    let u = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
    if (!u) {
      e = validarSenha(senha); if (e) return res.status(400).json({ erro: e });
      u = { id: uid() };
      db.prepare("INSERT INTO users (id, username, nome, pass_hash, is_admin, must_change, created_at) VALUES (?,?,?,?,0,1,?)")
        .run(u.id, username, String(nome || username).slice(0, 120), bcrypt.hashSync(senha, 10), now());
    } else if (senha) {
      return res.status(409).json({ erro: "Esse usuário já existe. Deixe a senha em branco para só adicioná-lo a esta viagem." });
    }
    if (db.prepare("SELECT 1 FROM members WHERE trip_id = ? AND user_id = ?").get(req.params.tid, u.id))
      return res.status(409).json({ erro: "Esse usuário já está nesta viagem." });
    db.prepare("INSERT INTO members (trip_id, user_id, role, passageiro_id) VALUES (?,?,?,?)")
      .run(req.params.tid, u.id, papel, passageiro_id ? String(passageiro_id) : null);
    res.json({ ok: true, id: u.id });
  });

  app.patch("/api/trips/:tid/membros/:uid", auth, membro, organizador, (req, res) => {
    const alvo = db.prepare("SELECT m.*, u.is_admin FROM members m JOIN users u ON u.id = m.user_id WHERE m.trip_id = ? AND m.user_id = ?").get(req.params.tid, req.params.uid);
    if (!alvo) return res.status(404).json({ erro: "Pessoa não encontrada nesta viagem." });
    const { passageiro_id, senha, role } = req.body || {};
    if (passageiro_id !== undefined) db.prepare("UPDATE members SET passageiro_id = ? WHERE trip_id = ? AND user_id = ?").run(passageiro_id || null, req.params.tid, req.params.uid);
    if (role === "organizador" || role === "participante") {
      if (req.params.uid === req.user.id) return res.status(400).json({ erro: "Você não pode mudar o próprio papel." });
      db.prepare("UPDATE members SET role = ? WHERE trip_id = ? AND user_id = ?").run(role, req.params.tid, req.params.uid);
    }
    if (senha) {
      const e = validarSenha(senha); if (e) return res.status(400).json({ erro: e });
      // só redefine quem participa apenas de viagens que este organizador organiza (ou se for administrador)
      const outras = db.prepare(`SELECT COUNT(*) n FROM members m WHERE m.user_id = ? AND m.trip_id NOT IN
        (SELECT trip_id FROM members WHERE user_id = ? AND role = 'organizador')`).get(req.params.uid, req.user.id).n;
      if (alvo.is_admin || (!req.user.is_admin && outras > 0)) return res.status(403).json({ erro: "Essa pessoa também está em viagens de outro organizador. Peça ao administrador para redefinir a senha." });
      db.prepare("UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?").run(bcrypt.hashSync(senha, 10), req.params.uid);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(req.params.uid);
    }
    res.json({ ok: true });
  });

  app.delete("/api/trips/:tid/membros/:uid", auth, membro, organizador, (req, res) => {
    if (req.params.uid === req.user.id) return res.status(400).json({ erro: "Você não pode remover a si mesmo." });
    db.prepare("DELETE FROM members WHERE trip_id = ? AND user_id = ?").run(req.params.tid, req.params.uid);
    res.json({ ok: true });
  });

  /* arquivos (comprovantes, documentos) */
  const upload = multer({
    storage: multer.diskStorage({ destination: FILES_DIR, filename: (req, f, cb) => cb(null, uid()) }),
    limits: { fileSize: MAX_FILE, files: 1 },
    fileFilter: (req, f, cb) => cb(null, /^image\//.test(f.mimetype) || f.mimetype === "application/pdf"),
  });
  app.post("/api/trips/:tid/arquivos", auth, membro, organizador, (req, res) => {
    upload.single("arquivo")(req, res, err => {
      if (err) return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ erro: err.code === "LIMIT_FILE_SIZE" ? "O arquivo passa de 20 MB." : "Não foi possível receber o arquivo." });
      const f = req.file;
      if (!f) return res.status(400).json({ erro: "Envie uma imagem ou um PDF." });
      const nome = Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 200);
      db.prepare("INSERT INTO files (id, trip_id, nome, tipo, size, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
        .run(f.filename, req.params.tid, nome, f.mimetype, f.size, req.user.id, now());
      res.json({ id: f.filename, nome, tipo: f.mimetype });
    });
  });
  app.get("/api/trips/:tid/arquivos/:fid", auth, membro, (req, res) => {
    const f = db.prepare("SELECT * FROM files WHERE id = ? AND trip_id = ?").get(req.params.fid, req.params.tid);
    if (!f) return res.status(404).json({ erro: "Arquivo não encontrado." });
    if (req.membro.role !== "organizador") {
      const vis = arquivosVisiveis(filtrarParaParticipante(lerViagem(req.params.tid), req.membro.passageiro_id));
      if (!vis.has(f.id)) return res.status(404).json({ erro: "Arquivo não encontrado." });
    }
    res.set("Content-Type", f.tipo);
    res.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(f.nome)}`);
    res.set("Cache-Control", "private, max-age=86400");
    res.sendFile(path.join(FILES_DIR, f.id));
  });

  /* configurações (só administrador) */
  app.get("/api/admin/config", auth, admin, (req, res) => res.json({ tunel: tunel.status() }));
  app.put("/api/admin/config/tunel", auth, admin, (req, res) => {
    const r = tunel.salvar(req.body && req.body.token);
    if (r.erro) return res.status(400).json({ erro: r.erro });
    res.json({ tunel: tunel.status() });
  });
  app.delete("/api/admin/config/tunel", auth, admin, (req, res) => { tunel.remover(); res.json({ tunel: tunel.status() }); });

  atualizacao.rotas(app, { auth, admin });
  lembretes.rotas(app, { auth, admin, membro, organizador, lerViagem });

  app.use("/api", (req, res) => res.status(404).json({ erro: "Rota não encontrada." }));

  /* app (PWA) */
  const pub = path.join(__dirname, "..", "public");
  app.get("/sw.js", (req, res) => { res.set("Cache-Control", "no-cache"); res.sendFile(path.join(pub, "sw.js")); });
  app.use(express.static(pub, { index: "index.html", setHeaders: (res, p) => {
    if (p.endsWith(".html") || p.endsWith(".webmanifest")) res.set("Cache-Control", "no-cache");
  } }));
  app.get("*", (req, res) => res.sendFile(path.join(pub, "index.html")));
  return app;
}

/* limpeza de sessões vencidas */
setInterval(() => db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now()), 6 * 3600e3).unref();

if (require.main === module) {
  createApp().listen(PORT, () => { console.log(`Viagens rodando na porta ${PORT}`); tunel.aoIniciar(); lembretes.iniciarAgendador(lerViagem); });
}
module.exports = { createApp };
