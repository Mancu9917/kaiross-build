// Prove delle verifiche pure del controllo della chat: node --test .github/scripts/controllo-chat.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { casoValido, normalizza, verificaCaso } from './controllo-chat-verifica.ts';
import type { Caso, Esito } from './controllo-chat-verifica.ts';

const caso: Caso = { domanda: 'Quanto dura la garanzia?', documento: 'Condizioni di vendita', pagina: 3 };

function risposta(over: Partial<{ text: string; sources: unknown[]; status: number; secondi: number }> = {}): Esito {
  return {
    status: over.status ?? 200,
    secondi: over.secondi ?? 4.2,
    corpo: {
      text: over.text ?? 'La garanzia dura 24 mesi [1].',
      sources: over.sources ?? [{ index: 1, kind: 'document', title: 'Condizioni di vendita 2026.pdf', documentId: 'b6c1c3a0-0000-4000-8000-000000000001', page: 3, snippet: 'x' }],
    },
  };
}
const controlli = (c: Caso, e: Esito) => verificaCaso(c, e).map((f) => f.controllo);

test('risposta buona: nessun fallimento', () => {
  assert.deepEqual(controlli(caso, risposta()), []);
});

test('pagina in un intervallo di pagine', () => {
  const e = risposta({ sources: [{ index: 1, title: 'Condizioni di vendita', page: 2, pageEnd: 4, snippet: '' }] });
  assert.deepEqual(controlli(caso, e), []);
});

test('risposta vuota', () => {
  assert.deepEqual(controlli(caso, risposta({ text: '   ' })), ['risposta-vuota']);
});

test('«nessuna fonte» (anche con accenti e lingue diverse)', () => {
  assert.ok(controlli(caso, risposta({ text: 'Non ho trovato questa informazione nei documenti.', sources: [] })).includes('nessuna-fonte'));
  assert.ok(controlli({ domanda: 'x' }, risposta({ text: "Je n'ai pas trouvé cette information dans les documents", sources: [] })).includes('nessuna-fonte'));
});

test('citazione su pagina sbagliata', () => {
  const e = risposta({ sources: [{ index: 1, title: 'Condizioni di vendita', page: 7, snippet: '' }] });
  assert.deepEqual(controlli(caso, e), ['pagina-attesa']);
});

test('documento sbagliato e fonti assenti', () => {
  const altro = risposta({ sources: [{ index: 1, title: 'Listino.pdf', page: 3, snippet: '' }] });
  assert.deepEqual(controlli(caso, altro), ['documento-atteso']);
  assert.deepEqual(controlli(caso, risposta({ sources: [] })), ['citazioni']);
});

test('documento indicato per id', () => {
  const c: Caso = { domanda: 'x', documento: 'B6C1C3A0-0000-4000-8000-000000000001' };
  assert.deepEqual(controlli(c, risposta()), []);
});

test('artefatti: «D1 ·», [D2], (D3), id interni', () => {
  for (const t of ['Ecco: D1 · Catalogo.pdf [1]', 'Vedi [D2] [1]', 'Il file (D3) [1]', 'dataset ds_abc12345 [1]', 'ha chiamato search_knowledge [1]']) {
    assert.deepEqual(controlli(caso, risposta({ text: t })), ['artefatti'], t);
  }
});

test('marker [n] senza fonte', () => {
  assert.deepEqual(controlli(caso, risposta({ text: 'Dura 24 mesi [1][4].' })), ['marker-senza-fonte']);
});

test('tempo oltre soglia, anche con soglia del caso', () => {
  assert.deepEqual(controlli(caso, risposta({ secondi: 61 })), ['tempo']);
  assert.deepEqual(controlli({ ...caso, maxSecondi: 3 }, risposta()), ['tempo']);
  assert.deepEqual(controlli(caso, { status: 0, secondi: 150, corpo: null, scaduto: true }), ['tempo']);
});

test('parola del brain mancante o presente (senza accenti né maiuscole)', () => {
  const brain: Caso = { domanda: 'Chi è il referente?', parola: 'Perù' };
  assert.deepEqual(controlli(brain, risposta({ text: 'Il referente è Rossi.', sources: [] })), ['parola']);
  assert.deepEqual(controlli(brain, risposta({ text: 'Il referente lavora in PERU.', sources: [] })), []);
});

test('errori di rete e di stato', () => {
  assert.deepEqual(controlli(caso, { status: 0, secondi: 1, corpo: null }), ['rete']);
  assert.deepEqual(controlli(caso, { status: 402, secondi: 1, corpo: { code: 'billing.frozen' } }), ['http-402']);
});

test('nel nome del controllo non finisce testo dei clienti', () => {
  const e = risposta({ text: 'Segreto del cliente D1 · riservato.pdf', sources: [] });
  for (const f of verificaCaso(caso, e)) assert.match(f.controllo, /^[a-z0-9-]+$/);
});

test('validità dei casi', () => {
  assert.ok(casoValido({ domanda: 'x', pagina: 2, maxSecondi: 30 }));
  assert.ok(!casoValido({ domanda: '' }));
  assert.ok(!casoValido({ domanda: 'x', pagina: '2' }));
  assert.ok(!casoValido(null));
  assert.equal(normalizza('Perù’s'), "peru's");
});
