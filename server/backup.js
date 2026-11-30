"use strict";
/* Gera uma cópia consistente do banco em DATA_DIR/backups/viagens-AAAAMMDD-HHMM.db */
const path = require("path");
const fs = require("fs");
const { db, DATA_DIR } = require("./db");
const dir = path.join(DATA_DIR, "backups");
fs.mkdirSync(dir, { recursive: true });
const d = new Date(); const p = n => String(n).padStart(2, "0");
const nome = `viagens-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.db`;
db.backup(path.join(dir, nome)).then(() => { console.log(path.join("backups", nome)); process.exit(0); })
  .catch(e => { console.error("Falha no backup:", e.message); process.exit(1); });
