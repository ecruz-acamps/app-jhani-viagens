"use strict";
/* Importa um arquivo JSON exportado do app antigo para uma viagem.
   Uso (dentro do container): node server/importar.js <id-da-viagem> <arquivo.json>
   O JSON tem as chaves viagem, passageiros, hospedagens, voos, despesas, pagamentos, roteiro. */
const fs = require("fs");
const { db } = require("./db");
const [tid, arq] = process.argv.slice(2);
if (!tid || !arq) { console.error("Uso: node server/importar.js <id-da-viagem> <arquivo.json>"); process.exit(1); }
if (!db.prepare("SELECT 1 FROM trips WHERE id = ?").get(tid)) { console.error("Viagem não encontrada:", tid); process.exit(1); }
const dados = JSON.parse(fs.readFileSync(arq, "utf8"));
const COLS = ["passageiros", "hospedagens", "voos", "despesas", "pagamentos", "roteiro"];
const put = db.prepare(`INSERT INTO docs (trip_id, col, id, data, updated_at) VALUES (?,?,?,?,?)
  ON CONFLICT(trip_id, col, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`);
let n = 0;
db.transaction(() => {
  if (dados.viagem) { put.run(tid, "viagem", "info", JSON.stringify(dados.viagem), Date.now()); n++; }
  for (const c of COLS) for (const [id, d] of Object.entries(dados[c] || {})) { const x = { ...d }; delete x.id; put.run(tid, c, id, JSON.stringify(x), Date.now()); n++; }
})();
console.log(`${n} registros importados.`);
