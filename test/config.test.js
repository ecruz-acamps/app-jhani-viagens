"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"); const os = require("os"); const path = require("path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "viagens-cfg-"));
process.env.ADMIN_USER = "erick"; process.env.ADMIN_PASSWORD = "segredo123";
// cloudflared falso: anuncia a conexão e fica rodando
const bin = path.join(process.env.DATA_DIR, "cloudflared-falso");
fs.writeFileSync(bin, `#!/bin/sh\n[ -n "$TUNNEL_TOKEN" ] || exit 3\necho "INF Registered tunnel connection connIndex=0 token=$TUNNEL_TOKEN" >&2\nexec sleep 60\n`, { mode: 0o755 });
process.env.CLOUDFLARED_BIN = bin;
const { createApp } = require("../server/index.js");
const tunel = require("../server/tunel.js");

let base, server;
test.before(async () => { server = createApp().listen(0); await new Promise(r => server.once("listening", r)); base = `http://127.0.0.1:${server.address().port}/api`; });
test.after(() => { tunel.parar(); server.close(); });

function cliente() {
  let cookie = "";
  return async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    return { status: r.status, body: await r.json() };
  };
}
const espera = ms => new Promise(r => setTimeout(r, ms));

test("token da Cloudflare: só administrador, nunca devolvido inteiro", async () => {
  const token = "eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYiLCJzIjoiWFlaIn0XYZ987";
  const adm = cliente();
  await adm("POST", "/login", { username: "erick", password: "segredo123" });
  assert.equal((await adm("GET", "/admin/config")).body.tunel.configurado, false);
  assert.equal((await adm("PUT", "/admin/config/tunel", { token: "qualquer coisa" })).status, 400);

  const r = await adm("PUT", "/admin/config/tunel", { token: `sudo cloudflared service install ${token}` });
  assert.equal(r.status, 200);
  assert.equal(r.body.tunel.configurado, true);
  assert.equal(r.body.tunel.final, token.slice(-6));
  await espera(300);
  const st = (await adm("GET", "/admin/config")).body;
  assert.equal(st.tunel.conectado, true);
  assert.ok(!JSON.stringify(st).includes(token), "o token não pode voltar na resposta");

  // participante não vê nem altera
  const t = (await adm("POST", "/trips", { nome: "Teste" })).body.id;
  await adm("POST", `/trips/${t}/membros`, { username: "bia", nome: "Bia", senha: "temp1234" });
  const bia = cliente();
  await bia("POST", "/login", { username: "bia", password: "temp1234" });
  assert.equal((await bia("GET", "/admin/config")).status, 403);
  assert.equal((await bia("PUT", "/admin/config/tunel", { token })).status, 403);
  assert.equal((await bia("DELETE", "/admin/config/tunel")).status, 403);

  const d = await adm("DELETE", "/admin/config/tunel");
  assert.equal(d.body.tunel.configurado, false);
  assert.equal(d.body.tunel.rodando, false);
});
