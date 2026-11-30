"use strict";
/* O que um participante pode ver da viagem.
   Regra: vê roteiro, voos, hospedagens e dados gerais; vê só o próprio cadastro completo
   (dos outros, apenas o nome); vê só as despesas em que tem parte e só os próprios pagamentos. */

function participa(d, pid) {
  if (!pid) return false;
  const ids = d.dividir && Array.isArray(d.participantes) && d.participantes.length ? d.participantes : (d.pagador ? [d.pagador] : []);
  return ids.includes(pid);
}

function filtrarParaParticipante(dados, pid) {
  const out = {
    viagem: dados.viagem || {},
    hospedagens: {}, voos: {}, roteiro: dados.roteiro || {},
    passageiros: {}, despesas: {}, pagamentos: {},
  };
  // hospedagens e voos sem o vínculo à despesa de quem não participa
  for (const [id, h] of Object.entries(dados.hospedagens || {})) out.hospedagens[id] = { ...h, despesaId: h.despesaId && dados.despesas[h.despesaId] && participa(dados.despesas[h.despesaId], pid) ? h.despesaId : null };
  // cartão de embarque: só o da própria pessoa (ou um sem dono, quando ela está no voo)
  for (const [id, v] of Object.entries(dados.voos || {})) {
    const noVoo = !!pid && Array.isArray(v.passageiros) && v.passageiros.includes(pid);
    const cartoes = (v.cartoes || []).filter(c => c && (c.passageiro ? c.passageiro === pid : noVoo));
    out.voos[id] = { ...v, cartoes, despesaId: v.despesaId && dados.despesas[v.despesaId] && participa(dados.despesas[v.despesaId], pid) ? v.despesaId : null };
  }
  for (const [id, p] of Object.entries(dados.passageiros || {})) out.passageiros[id] = id === pid ? p : { id, nome: p.nome };
  for (const [id, d] of Object.entries(dados.despesas || {})) if (participa(d, pid)) out.despesas[id] = d;
  for (const [id, p] of Object.entries(dados.pagamentos || {})) if (pid && p.pessoa === pid) out.pagamentos[id] = p;
  return out;
}

function arquivosVisiveis(dadosFiltrados) {
  const s = new Set();
  for (const d of Object.values(dadosFiltrados.despesas || {})) if (d.comprovante && d.comprovante.id) s.add(d.comprovante.id);
  for (const v of Object.values(dadosFiltrados.voos || {})) for (const c of v.cartoes || []) if (c && c.id) s.add(c.id);
  for (const p of Object.values(dadosFiltrados.passageiros || {})) for (const doc of p.docs || []) if (doc && doc.id) s.add(doc.id);
  return s;
}

module.exports = { filtrarParaParticipante, arquivosVisiveis, participa };
