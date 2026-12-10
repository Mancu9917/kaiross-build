// Controllo quotidiano della chat (workflow controllo-chat.yml): per un'istanza fa le domande di riferimento a
// POST /api/v1/agents/{id}/chat (stream:false, Bearer kai_…) e verifica ogni risposta con controllo-chat-verifica.ts.
//
// Riservatezza: nel log PUBBLICO escono solo «istanza caso N: controllo» e i conteggi. Domande, risposte, titoli dei
// documenti e dettagli vanno solo nel file CHAT_DETAIL_LOG, che il workflow pubblica cifrato.
//
// Ambiente: CHAT_ISTANZA (nome), CHAT_URL (https://…, senza /api), CHAT_KEY, CHAT_CASES (JSON), CHAT_AGENT (facoltativo),
// CHAT_DETAIL_LOG (facoltativo). Uscita 0 = tutti i casi passati, 1 = almeno un caso rotto, 2 = configurazione sbagliata.
import { appendFileSync } from 'node:fs';
import { casoValido, leggiCasi, verificaCaso } from './controllo-chat-verifica.ts';
import type { Caso, Esito, Fallimento } from './controllo-chat-verifica.ts';

const ISTANZA = process.env['CHAT_ISTANZA'] ?? '?';

function dettaglio(riga: string): void {
  const f = process.env['CHAT_DETAIL_LOG'];
  if (f) appendFileSync(f, `${riga}\n`);
}

async function chiedi(base: string, chiave: string, agente: string, caso: Caso): Promise<Esito> {
  const limite = ((caso.maxSecondi ?? 60) + 60) * 1000;
  const inizio = performance.now();
  try {
    const r = await fetch(`${base.replace(/\/+$/, '')}/api/v1/agents/${encodeURIComponent(agente)}/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${chiave}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: caso.domanda, stream: false }),
      signal: AbortSignal.timeout(limite),
    });
    const corpo: unknown = await r.json().catch(() => null);
    return { status: r.status, secondi: (performance.now() - inizio) / 1000, corpo };
  } catch (e) {
    const scaduto = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return { status: 0, secondi: (performance.now() - inizio) / 1000, corpo: null, scaduto };
  }
}

async function agentePredefinito(base: string, chiave: string): Promise<string | null> {
  try {
    const r = await fetch(`${base.replace(/\/+$/, '')}/api/v1/agents`, { headers: { authorization: `Bearer ${chiave}` }, signal: AbortSignal.timeout(30_000) });
    const j = (await r.json()) as { agents?: { id?: string }[] };
    return j.agents?.length === 1 && typeof j.agents[0]?.id === 'string' ? j.agents[0].id : null;
  } catch {
    return null;
  }
}

async function main(): Promise<number> {
  const base = process.env['CHAT_URL'] ?? '';
  const chiave = process.env['CHAT_KEY'] ?? '';
  let casi: unknown[];
  try {
    casi = leggiCasi(process.env['CHAT_CASES'] ?? '');
  } catch {
    console.log(`${ISTANZA}: configurazione non valida (CHAT_CASES)`);
    return 2;
  }
  if (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:|\/|$))/.test(base) || chiave === '' || casi.length === 0) {
    console.log(`${ISTANZA}: configurazione non valida (indirizzo, chiave o casi)`);
    return 2;
  }
  const predefinito = process.env['CHAT_AGENT'] || (await agentePredefinito(base, chiave));

  let rotti = 0;
  for (const [i, c] of casi.entries()) {
    const n = i + 1;
    let fallimenti: Fallimento[];
    if (!casoValido(c)) {
      fallimenti = [{ controllo: 'caso-non-valido', dettaglio: 'caso scritto male' }];
    } else {
      const agente = c.agente ?? predefinito;
      if (!agente) fallimenti = [{ controllo: 'caso-non-valido', dettaglio: 'agente non indicato (CHAT_AGENT o campo agente)' }];
      else fallimenti = verificaCaso(c, await chiedi(base, chiave, agente, c));
    }
    if (fallimenti.length > 0) rotti++;
    for (const f of fallimenti) {
      console.log(`${ISTANZA} caso ${n}: ${f.controllo}`);
      dettaglio(`${ISTANZA} caso ${n}: ${f.controllo}: ${f.dettaglio}${casoValido(c) ? ` | domanda: ${c.domanda}` : ''}`);
    }
  }
  console.log(`${ISTANZA}: ${casi.length - rotti}/${casi.length} casi ok`);
  return rotti > 0 ? 1 : 0;
}

process.exitCode = await main();
