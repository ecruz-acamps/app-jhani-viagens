"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"); const os = require("os"); const path = require("path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "viagens-test-"));
process.env.ADMIN_USER = "erick"; process.env.ADMIN_PASSWORD = "segredo123";
const { createApp } = require("../server/index.js");

let base, server;
test.before(async () => { server = createApp().listen(0); await new Promise(r => server.once("listening", r)); base = `http://127.0.0.1:${server.address().port}/api`; });
test.after(() => server.close());

function cliente() {
  let cookie = "";
  return async (method, url, body, form) => {
    const r = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(body && !form ? { "content-type": "application/json" } : {}) }, body: form ? body : body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    const ct = r.headers.get("content-type") || "";
    return { status: r.status, body: ct.includes("json") ? await r.json() : await r.arrayBuffer() };
  };
}

test("fluxo completo com isolamento", async () => {
  const adm = cliente();
  assert.equal((await adm("POST", "/login", { username: "erick", password: "errada" })).status, 401);
  assert.equal((await adm("POST", "/login", { username: "erick", password: "segredo123" })).status, 200);
  const t1 = (await adm("POST", "/trips", { nome: "Japão 2027" })).body.id;
  const t2 = (await adm("POST", "/trips", { nome: "Outra viagem" })).body.id;

  for (const [id, nome] of [["pA", "Ana"], ["pB", "Bia"], ["pC", "Caio"]])
    assert.equal((await adm("PUT", `/trips/${t1}/docs/passageiros/${id}`, { nome, cpf: "000" + id })).status, 200);
  // arquivo de comprovante
  const fd = new FormData(); fd.append("arquivo", new Blob([Buffer.from("%PDF-1.4 teste")], { type: "application/pdf" }), "recibo.pdf");
  const arq = (await adm("POST", `/trips/${t1}/arquivos`, fd, true)).body;
  assert.ok(arq.id);
  await adm("PUT", `/trips/${t1}/docs/despesas/d1`, { descricao: "Hotel", valor: 90000, pagador: "pA", dividir: true, participantes: ["pA", "pB"], forma: "credito", parcelas: 3, comprovante: { id: arq.id, nome: "recibo.pdf", tipo: "application/pdf" } });
  await adm("PUT", `/trips/${t1}/docs/despesas/d2`, { descricao: "Jantar só Caio", valor: 5000, pagador: "pC", dividir: false, participantes: [] });
  await adm("PUT", `/trips/${t1}/docs/pagamentos/2027-01_pB`, { mes: "2027-01", pessoa: "pB" });
  await adm("PUT", `/trips/${t1}/docs/pagamentos/2027-01_pC`, { mes: "2027-01", pessoa: "pC" });

  // acesso da Bia
  assert.equal((await adm("POST", `/trips/${t1}/membros`, { username: "bia", nome: "Bia", senha: "temp1234", passageiro_id: "pB" })).status, 200);
  const bia = cliente();
  await bia("POST", "/login", { username: "bia", password: "temp1234" });
  const me = (await bia("GET", "/me")).body;
  assert.equal(me.user.must_change, true);
  assert.deepEqual(me.trips.map(t => t.id), [t1]);

  const d = (await bia("GET", `/trips/${t1}/data`)).body;
  assert.equal(d.role, "participante");
  assert.deepEqual(Object.keys(d.despesas), ["d1"]);
  assert.deepEqual(Object.keys(d.pagamentos), ["2027-01_pB"]);
  assert.equal(d.passageiros.pB.cpf, "000pB");
  assert.equal(d.passageiros.pA.cpf, undefined);
  assert.equal(d.passageiros.pC.nome, "Caio");

  // não escreve, não vê outra viagem, não lista acessos
  assert.equal((await bia("PUT", `/trips/${t1}/docs/despesas/x`, { valor: 1 })).status, 403);
  assert.equal((await bia("GET", `/trips/${t2}/data`)).status, 404);
  assert.equal((await bia("GET", `/trips/${t1}/membros`)).status, 403);
  assert.equal((await bia("POST", "/trips", { nome: "x" })).status, 403);
  // vê o comprovante da despesa dela
  assert.equal((await bia("GET", `/trips/${t1}/arquivos/${arq.id}`)).status, 200);

  // Caio não vê o comprovante do hotel
  await adm("POST", `/trips/${t1}/membros`, { username: "caio", senha: "temp1234", passageiro_id: "pC" });
  const caio = cliente(); await caio("POST", "/login", { username: "caio", password: "temp1234" });
  assert.equal((await caio("GET", `/trips/${t1}/arquivos/${arq.id}`)).status, 404);
  assert.deepEqual(Object.keys((await caio("GET", `/trips/${t1}/data`)).body.despesas), ["d2"]);

  // cartões de embarque: cada um vê só o seu; um sem dono vale para quem está no voo
  const up = async nome => { const f = new FormData(); f.append("arquivo", new Blob([Buffer.from("%PDF-1.4 " + nome)], { type: "application/pdf" }), nome + ".pdf"); return (await adm("POST", `/trips/${t1}/arquivos`, f, true)).body; };
  const cB = await up("bia"), cC = await up("caio"), cT = await up("todos");
  await adm("PUT", `/trips/${t1}/docs/voos/v1`, { origem: "GRU", destino: "LIS", passageiros: ["pB", "pC"], cartoes: [
    { ...cB, passageiro: "pB" }, { ...cC, passageiro: "pC" }, { ...cT, passageiro: null }] });
  await adm("PUT", `/trips/${t1}/docs/voos/v2`, { origem: "LIS", destino: "GRU", passageiros: ["pC"], cartoes: [{ ...cT, passageiro: null }] });
  const vb = (await bia("GET", `/trips/${t1}/data`)).body.voos;
  assert.deepEqual(vb.v1.cartoes.map(c => c.id).sort(), [cB.id, cT.id].sort());
  assert.deepEqual(vb.v2.cartoes, []);
  assert.equal((await bia("GET", `/trips/${t1}/arquivos/${cB.id}`)).status, 200);
  assert.equal((await bia("GET", `/trips/${t1}/arquivos/${cC.id}`)).status, 404);
  assert.equal((await caio("GET", `/trips/${t1}/arquivos/${cC.id}`)).status, 200);
  assert.equal((await adm("GET", `/trips/${t1}/data`)).body.voos.v1.cartoes.length, 3);

  // troca de senha
  assert.equal((await bia("POST", "/me/senha", { atual: "temp1234", nova: "minhanova1" })).status, 200);
  assert.equal((await bia("GET", "/me")).body.user.must_change, false);
  const bia2 = cliente();
  assert.equal((await bia2("POST", "/login", { username: "bia", password: "temp1234" })).status, 401);
  assert.equal((await bia2("POST", "/login", { username: "bia", password: "minhanova1" })).status, 200);
});
