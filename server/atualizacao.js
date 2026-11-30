"use strict";
/* Botão "Atualizar": o app não tem acesso ao Docker. Ele só pede ao container "atualizador"
   (rede interna, chave secreta) que verifique e aplique a atualização, e só o administrador,
   confirmando a própria senha, pode pedir isso. */
const bcrypt = require("bcryptjs");

const URL_ = (process.env.ATUALIZADOR_URL || "").replace(/\/+$/, "");
const KEY = process.env.ATUALIZADOR_KEY || "";

async function chamar(metodo, caminho) {
  const r = await fetch(URL_ + caminho, { method: metodo, headers: { Authorization: "Bearer " + KEY }, signal: AbortSignal.timeout(60e3) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.erro || "HTTP " + r.status), { status: r.status });
  return j;
}
async function estado() {
  if (!URL_) return { instalado: false };
  try { return { instalado: true, ...(await chamar("GET", "/estado")) }; }
  catch (e) { return { instalado: true, indisponivel: true, erro: "Não consegui falar com o atualizador (" + e.message + "). Se o app acabou de reiniciar, aguarde alguns segundos." }; }
}

const falhas = new Map();
function rotas(app, { auth, admin }) {
  app.get("/api/admin/atualizacao", auth, admin, async (req, res) => res.json(await estado()));
  app.post("/api/admin/atualizacao/verificar", auth, admin, async (req, res) => {
    if (!URL_) return res.status(409).json({ erro: "O atualizador não está instalado. Rode ./instalador.sh atualizador no servidor." });
    try { res.json({ instalado: true, ...(await chamar("POST", "/verificar")) }); } catch (e) { res.status(502).json({ erro: e.message }); }
  });
  app.post("/api/admin/atualizacao/aplicar", auth, admin, async (req, res) => {
    if (!URL_) return res.status(409).json({ erro: "O atualizador não está instalado. Rode ./instalador.sh atualizador no servidor." });
    const f = falhas.get(req.user.id);
    if (f && f.n >= 5 && Date.now() - f.em < 15 * 60e3) return res.status(429).json({ erro: "Muitas tentativas. Aguarde alguns minutos." });
    const senha = req.body && req.body.senha;
    if (typeof senha !== "string" || !bcrypt.compareSync(senha, req.user.pass_hash)) {
      const n = f && Date.now() - f.em < 15 * 60e3 ? f.n + 1 : 1; falhas.set(req.user.id, { n, em: f && n > 1 ? f.em : Date.now() });
      return res.status(403).json({ erro: "Senha incorreta." });
    }
    falhas.delete(req.user.id);
    try { console.log(`Atualização pedida por ${req.user.username}`); res.status(202).json({ instalado: true, ...(await chamar("POST", "/aplicar")) }); }
    catch (e) { res.status(e.status === 409 ? 409 : 502).json({ erro: e.message }); }
  });
}
module.exports = { rotas };
