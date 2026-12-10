// Controllo quotidiano della chat: funzioni pure di verifica, senza rete né file (le prove stanno in
// controllo-chat.test.ts). Sintassi solo cancellabile: gira con Node 24 senza build.

/** Un caso di riferimento (secret CHAT_CASES_<ISTANZA>, mai nel repository: le domande sono dei clienti). */
export interface Caso {
  domanda: string;
  /** Id dell'agente di prova; senza, vale quello dell'istanza. */
  agente?: string;
  /** Titolo (anche parziale) o id del documento che la risposta deve citare. */
  documento?: string;
  /** Pagina che la citazione deve coprire (con `documento`: la stessa fonte). */
  pagina?: number;
  /** Parola che la risposta deve contenere (casi del brain). */
  parola?: string;
  /** Tempo massimo di risposta in secondi (predefinito 60). */
  maxSecondi?: number;
}

/** Nomi dei controlli: sono le sole cose che escono nel log pubblico. */
export type Controllo =
  | 'caso-non-valido'
  | 'rete'
  | 'tempo'
  | 'risposta-vuota'
  | 'nessuna-fonte'
  | 'citazioni'
  | 'documento-atteso'
  | 'pagina-attesa'
  | 'artefatti'
  | 'marker-senza-fonte'
  | 'parola';

export interface Fallimento {
  controllo: Controllo | `http-${number}`;
  /** Dettaglio per il log cifrato (può contenere testo dei clienti): mai nel log pubblico. */
  dettaglio: string;
}

export interface Esito {
  /** Stato HTTP, 0 se la richiesta non è arrivata. */
  status: number;
  secondi: number;
  /** Corpo JSON già letto (null se non era JSON o la richiesta è fallita). */
  corpo: unknown;
  /** Il tempo è scaduto prima della risposta. */
  scaduto?: boolean;
}

export const MAX_SECONDI_PREDEFINITO = 60;

/** Frasi d'apertura delle risposte «senza informazione» (grounding-phrases.ts del backend), normalizzate. */
const NESSUNA_FONTE = [
  'non ho trovato questa informazione nei documenti',
  'nessuna fonte pertinente',
  'ich habe diese information in den dokumenten nicht gefunden',
  "je n'ai pas trouve cette information dans les documents",
  "i couldn't find this information in the documents",
  'i could not find this information in the documents',
];

/** Riferimenti interni che non devono comparire nella risposta: «D1 ·», «[D2]», «(D3)», id, nomi degli strumenti. */
const ARTEFATTI: RegExp[] = [
  /\bD\d+\s*[·•]/,
  /\[\s*D\d+\s*\]/,
  /\(\s*D\d+\s*\)/,
  /\b(?:search_knowledge|list_documents|use_skill|datasetId|chunk_id|chunkId)\b/i,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  /\bds_[0-9a-z]{6,}\b/,
];

/** Minuscole, senza accenti e con l'apostrofo normale: per confrontare testi senza sorprese. */
export function normalizza(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[’`´]/g, "'")
    .toLowerCase();
}

export function leggiCasi(json: string): Caso[] {
  const v: unknown = JSON.parse(json);
  if (!Array.isArray(v)) throw new Error('CHAT_CASES non è un array');
  return v as Caso[];
}

/** Il caso è scritto bene? (i secret li compila una persona). */
export function casoValido(c: unknown): c is Caso {
  if (typeof c !== 'object' || c === null) return false;
  const o = c as Record<string, unknown>;
  if (typeof o['domanda'] !== 'string' || o['domanda'].trim() === '') return false;
  for (const k of ['agente', 'documento', 'parola'] as const) if (o[k] !== undefined && typeof o[k] !== 'string') return false;
  for (const k of ['pagina', 'maxSecondi'] as const) if (o[k] !== undefined && (typeof o[k] !== 'number' || !Number.isFinite(o[k]) || (o[k] as number) <= 0)) return false;
  return true;
}

interface FonteLetta {
  index: number | null;
  titolo: string;
  documentId: string;
  da: number | null;
  a: number | null;
}

function fonti(corpo: unknown): FonteLetta[] {
  const raw = (corpo as { sources?: unknown } | null)?.sources;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null)
    .map((s) => {
      const pagina = typeof s['page'] === 'number' ? s['page'] : null;
      const fine = typeof s['pageEnd'] === 'number' ? s['pageEnd'] : pagina;
      return {
        index: typeof s['index'] === 'number' ? s['index'] : null,
        titolo: typeof s['title'] === 'string' ? s['title'] : '',
        documentId: typeof s['documentId'] === 'string' ? s['documentId'] : '',
        da: pagina,
        a: fine,
      };
    });
}

function coincideDocumento(f: FonteLetta, atteso: string): boolean {
  const a = normalizza(atteso).trim();
  return f.documentId.toLowerCase() === a || normalizza(f.titolo).includes(a);
}

/** Tutti i controlli su una risposta della chat JSON di /api/v1 (`{ text, sources[] }`). Vuoto = caso passato. */
export function verificaCaso(caso: Caso, esito: Esito): Fallimento[] {
  const out: Fallimento[] = [];
  const falla = (controllo: Fallimento['controllo'], dettaglio: string) => out.push({ controllo, dettaglio });
  const max = caso.maxSecondi ?? MAX_SECONDI_PREDEFINITO;

  if (esito.status === 0) {
    falla(esito.scaduto ? 'tempo' : 'rete', esito.scaduto ? `nessuna risposta entro il limite (${esito.secondi.toFixed(1)} s)` : 'richiesta non riuscita');
    return out;
  }
  if (esito.status !== 200) {
    falla(`http-${esito.status}`, JSON.stringify(esito.corpo)?.slice(0, 300) ?? '');
    return out;
  }
  if (esito.secondi > max) falla('tempo', `${esito.secondi.toFixed(1)} s, soglia ${max} s`);

  const testo = typeof (esito.corpo as { text?: unknown } | null)?.text === 'string' ? ((esito.corpo as { text: string }).text) : '';
  if (testo.trim() === '') {
    falla('risposta-vuota', 'testo vuoto');
    return out;
  }
  const norm = normalizza(testo);
  if (NESSUNA_FONTE.some((f) => norm.includes(f))) falla('nessuna-fonte', testo.slice(0, 200));

  const lette = fonti(esito.corpo);
  const attesaCitazione = caso.documento !== undefined || caso.pagina !== undefined;
  if (attesaCitazione && lette.length === 0) falla('citazioni', 'nessuna fonte nella risposta');
  else if (attesaCitazione) {
    const doc = caso.documento;
    const candidate = doc === undefined ? lette : lette.filter((f) => coincideDocumento(f, doc));
    if (doc !== undefined && candidate.length === 0) falla('documento-atteso', `atteso «${doc}», fonti: ${lette.map((f) => f.titolo).join(' | ')}`);
    else if (caso.pagina !== undefined) {
      const p = caso.pagina;
      if (!candidate.some((f) => f.da !== null && f.a !== null && f.da <= p && p <= f.a)) {
        falla('pagina-attesa', `attesa p. ${p}, citate: ${candidate.map((f) => `${f.da ?? '-'}${f.a !== f.da ? `-${f.a ?? '-'}` : ''}`).join(', ')}`);
      }
    }
  }

  const artefatto = ARTEFATTI.map((re) => re.exec(testo)).find((m) => m !== null);
  if (artefatto) falla('artefatti', `«${artefatto[0]}»`);

  if (lette.length > 0) {
    const indici = new Set(lette.map((f) => f.index));
    const orfani = [...testo.matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1])).filter((n) => !indici.has(n));
    if (orfani.length > 0) falla('marker-senza-fonte', `[${[...new Set(orfani)].join('], [')}]`);
  }

  if (caso.parola !== undefined && !norm.includes(normalizza(caso.parola))) falla('parola', `manca «${caso.parola}»`);
  return out;
}
