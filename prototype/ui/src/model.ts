// PROTOTYPE — throwaway. Ticket #8 "What the app looks like".
// One fake state model shared by every variant. Variants only decide WHERE things render.
// ?state=<key> picks the outcome the fake server gives (and jumps straight to that screen).
import { useEffect, useRef, useState } from 'react';

export const ALLERGY_ENTRIES = [
  'Gluten', 'Crustáceos', 'Huevo', 'Pescado', 'Cacahuetes', 'Soja', 'Leche',
  'Frutos de cáscara', 'Apio', 'Mostaza', 'Sésamo', 'Sulfitos', 'Altramuces', 'Moluscos',
  'Intolerancia a la lactosa',
] as const;

export type Ingredient = { name: string; qty: string; have: boolean; allergens: string[] };
export type Card = {
  id: string; name: string; minutes: number; servings: number;
  ingredients: Ingredient[]; steps: string[]; allergens: string[];
};

const base: Card[] = [
  {
    id: 'r1', name: 'Arroz con pollo y pimiento', minutes: 40, servings: 2,
    ingredients: [
      { name: 'Pechuga de pollo', qty: '300 g', have: true, allergens: [] },
      { name: 'Arroz', qty: '160 g', have: true, allergens: [] },
      { name: 'Pimiento rojo', qty: '1', have: true, allergens: [] },
      { name: 'Cebolla', qty: '1', have: true, allergens: [] },
      { name: 'Ajo', qty: '2 dientes', have: true, allergens: [] },
      { name: 'Caldo de pollo', qty: '500 ml', have: false, allergens: ['Apio'] },
      { name: 'Aceite de oliva', qty: '2 cucharadas', have: false, allergens: [] },
    ],
    steps: [
      'Trocea el pollo y salpimiéntalo.',
      'Dora el pollo en una cazuela con el aceite y resérvalo.',
      'Sofríe la cebolla, el ajo y el pimiento 8 minutos.',
      'Añade el arroz, remueve 1 minuto y vierte el caldo caliente.',
      'Incorpora el pollo y cuece 18 minutos a fuego medio.',
      'Deja reposar 5 minutos antes de servir.',
    ],
    allergens: ['Apio'],
  },
  {
    id: 'r2', name: 'Salteado de pollo al ajillo con pimiento', minutes: 20, servings: 2,
    ingredients: [
      { name: 'Pechuga de pollo', qty: '300 g', have: true, allergens: [] },
      { name: 'Pimiento rojo', qty: '1', have: true, allergens: [] },
      { name: 'Ajo', qty: '4 dientes', have: true, allergens: [] },
      { name: 'Arroz blanco', qty: '120 g', have: true, allergens: [] },
      { name: 'Vino blanco', qty: '50 ml', have: false, allergens: ['Sulfitos'] },
    ],
    steps: ['Cuece el arroz.', 'Saltea el pollo con el ajo laminado.', 'Añade el pimiento en tiras y el vino; reduce 3 minutos.', 'Sirve sobre el arroz.'],
    allergens: ['Sulfitos'],
  },
  {
    id: 'r3', name: 'Pimientos rellenos de arroz y pollo', minutes: 55, servings: 2,
    ingredients: [
      { name: 'Pimientos rojos', qty: '2', have: true, allergens: [] },
      { name: 'Arroz', qty: '100 g', have: true, allergens: [] },
      { name: 'Pollo', qty: '200 g', have: true, allergens: [] },
      { name: 'Cebolla', qty: '½', have: true, allergens: [] },
      { name: 'Queso rallado', qty: '40 g', have: false, allergens: ['Leche'] },
      { name: 'Tomate triturado', qty: '200 g', have: false, allergens: [] },
    ],
    steps: ['Precalienta el horno a 190 °C.', 'Cuece el arroz 12 minutos.', 'Sofríe cebolla y pollo picado, mezcla con el arroz y el tomate.', 'Rellena los pimientos, cubre con queso y hornea 30 minutos.'],
    allergens: ['Leche'],
  },
];

function adapted(c: Card): { card: Card; changed: string[] } {
  // Fake Adaptation: "para 6 personas" — triples quantities.
  const mult = (q: string) => q.replace(/^(\d+)/, (n) => String(Number(n) * 3));
  return {
    card: { ...c, servings: 6, minutes: c.minutes + 10, ingredients: c.ingredients.map((i) => ({ ...i, qty: mult(i.qty) })) },
    changed: ['servings', 'minutes', ...c.ingredients.map((i) => 'ing:' + i.name)],
  };
}

export const STATES: Record<string, string> = {
  ok: 'Todo bien (flujo completo)',
  input_invalid: 'Lista vacía / demasiado larga',
  slow: 'Propuesta lenta (>20 s)',
  retrying: 'Reintentando (429/529)',
  retries_exhausted: 'Reintentos agotados',
  timeout: 'Timeout',
  invalid_schema: 'Esquema inválido tras reintento',
  refusal: 'Negativa / respuesta vacía',
  discarded: 'Descartada 1 por alergias',
  all_discarded: 'Todas descartadas',
  usage_person: 'Límite de uso (persona)',
  usage_ip: 'Límite de uso (IP)',
  chat_streaming: 'Chat: respondiendo (Detener)',
  chat_updated: 'Chat: ficha actualizada',
  chat_stopped: 'Chat: detenido por la persona',
  chat_cut: 'Chat: stream cortado',
  chat_rejected: 'Chat: adaptación rechazada (alergia)',
  chat_error: 'Chat: reintentos agotados',
  chat_refusal: 'Chat: negativa',
};

// Copy. Quoted lines marked ★ are already decided in closed tickets; the rest is a proposal.
export const COPY = {
  disclaimer: 'Información orientativa. Revisa siempre las etiquetas de los productos.', // brief
  profileHelp: 'Solo comprobamos estos 15. Si tienes otra alergia, revisa tú las etiquetas.', // ★ #7
  profileDevice: 'Se guarda solo en este navegador.', // ★ #6 consequence
  discarded: (n: number) => n === 1 ? 'Hemos descartado 1 receta que no encajaba con tu perfil de alergias.' : `Hemos descartado ${n} recetas que no encajaban con tu perfil de alergias.`, // ★ #7, plural fixed in #8
  allDiscarded: 'No hemos encontrado recetas seguras con estos ingredientes para tu perfil.', // ★ #7
  usagePerson: 'Has llegado al límite de uso de hoy. Vuelve a partir de las 00:00.', // ★ #6
  usageIp: 'Demasiadas peticiones seguidas; espera unos minutos.', // ★ #6
  rejected: 'No he aplicado el cambio: la nueva versión contiene cacahuete, que está en tu perfil.', // ★ #7
  slow: (s: number) => `Está tardando más de lo normal (${s} s). Puedes esperar o detenerlo.`,
  retrying: (a: number, m: number) => `Claude está muy solicitado; reintentando (${a} de ${m})…`,
  retriesExhausted: 'Claude está saturado ahora mismo. Tu lista sigue aquí: prueba otra vez en un momento.',
  timeout: 'Claude no ha respondido a tiempo y hemos cancelado la petición. Tu lista sigue aquí.',
  invalidSchema: 'Claude ha devuelto recetas incompletas dos veces seguidas. Prueba otra vez o cambia un poco la lista.',
  refusal: 'Claude no ha propuesto recetas con esta lista. Prueba a escribirla de otra forma o añadir ingredientes.',
  inputEmpty: 'Escribe al menos un ingrediente.',
  inputLong: (n: number, max: number) => `La lista es demasiado larga (${n}/${max} caracteres). Recórtala un poco.`,
  chatStopped: 'Detenida. La respuesta está incompleta.',
  chatCut: 'Se cortó la conexión. La respuesta está incompleta.',
  chatError: 'Claude está saturado ahora mismo. Tu mensaje sigue aquí: prueba otra vez.',
  chatRefusal: 'Claude no ha respondido a esto. Prueba a pedirlo de otra forma.',
  cardPending: 'Preparando la ficha actualizada…',
  newChat: 'Elegir otra receta empieza una conversación nueva.',
};
export const MAX_INPUT = 1000;

export type Msg = {
  id: number; role: 'user' | 'assistant' | 'app'; text: string;
  status?: 'streaming' | 'stopped' | 'cut' | 'error' | 'notApplied';
};
export type ProposalError = { kind: 'retries_exhausted' | 'timeout' | 'invalid_schema' | 'refusal'; text: string };
export type Phase = 'input' | 'loading' | 'proposals' | 'recipe';

const STREAM_TEXT = 'Claro. Para 6 personas triplico las cantidades y alargo un poco la cocción del arroz, porque en una cazuela más llena tarda más en hacerse. Usa una cazuela ancha para que el arroz quede en una capa fina.';

const CHAT_STATES = new Set(['chat_streaming', 'chat_updated', 'chat_stopped', 'chat_cut', 'chat_rejected', 'chat_error', 'chat_refusal']);

let msgId = 1;
export function useProto(stateKey: string) {
  const [phase, setPhase] = useState<Phase>('input');
  const [ingredients, setIngredients] = useState('pollo, arroz, pimiento, cebolla, ajo');
  const [profile, setProfile] = useState<Set<string>>(new Set(['Cacahuetes', 'Gluten']));
  const [inputError, setInputError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [retry, setRetry] = useState<{ a: number; m: number } | null>(null);
  const [proposalError, setProposalError] = useState<ProposalError | null>(null);
  const [proposals, setProposals] = useState<Card[]>([]);
  const [discarded, setDiscarded] = useState(0);
  const [allDiscarded, setAllDiscarded] = useState(false);
  const [card, setCard] = useState<Card | null>(null);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [chat, setChat] = useState<Msg[]>([]);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [cardPending, setCardPending] = useState(false);
  const [limit, setLimit] = useState<{ scope: 'person' | 'ip'; text: string } | null>(null);
  const timers = useRef<number[]>([]);
  const clear = () => { timers.current.forEach((t) => clearTimeout(t)); timers.current = []; };
  const later = (ms: number, f: () => void) => { timers.current.push(window.setTimeout(f, ms)); };

  // Jump straight to the screen the chosen state is about.
  useEffect(() => {
    clear();
    setInputError(null); setProposalError(null); setRetry(null); setLimit(null); setChanged(new Set());
    setDiscarded(0); setAllDiscarded(false); setStreaming(false); setCardPending(false); setDraft('');
    setPhase('input'); setChat([]); setCard(null); setProposals([]);
    const k = stateKey;
    if (k === 'input_invalid') { setIngredients('x'.repeat(0)); setInputError(COPY.inputEmpty); }
    if (k === 'slow') { setPhase('loading'); setElapsed(23); tickFrom(23); }
    if (k === 'retrying') { setPhase('loading'); setElapsed(6); setRetry({ a: 2, m: 3 }); tickFrom(6); }
    if (['retries_exhausted', 'timeout', 'invalid_schema', 'refusal'].includes(k)) setProposalError(errFor(k));
    if (k === 'discarded') { setPhase('proposals'); setProposals(base.slice(0, 2)); setDiscarded(1); }
    if (k === 'all_discarded') { setPhase('proposals'); setAllDiscarded(true); }
    if (k === 'usage_person') setLimit({ scope: 'person', text: COPY.usagePerson });
    if (k === 'usage_ip') setLimit({ scope: 'ip', text: COPY.usageIp });
    if (CHAT_STATES.has(k)) {
      setPhase('recipe'); setProposals(base); setCard(base[0]);
      const u: Msg = { id: msgId++, role: 'user', text: 'Hazla para 6 personas' };
      const partial = STREAM_TEXT.slice(0, 90);
      if (k === 'chat_streaming') { setChat([u, { id: msgId++, role: 'assistant', text: partial, status: 'streaming' }]); setStreaming(true); }
      if (k === 'chat_updated') { const a = adapted(base[0]); setCard(a.card); setChanged(new Set(a.changed)); setChat([u, { id: msgId++, role: 'assistant', text: STREAM_TEXT }]); }
      if (k === 'chat_stopped') setChat([u, { id: msgId++, role: 'assistant', text: partial, status: 'stopped' }]);
      if (k === 'chat_cut') setChat([u, { id: msgId++, role: 'assistant', text: partial, status: 'cut' }]);
      if (k === 'chat_rejected') setChat([{ id: msgId++, role: 'user', text: 'Añádele cacahuetes por encima' }, { id: msgId++, role: 'assistant', text: 'Te propongo un toque crujiente con cacahuete tostado picado al servir.' }, { id: msgId++, role: 'app', text: COPY.rejected, status: 'notApplied' }]);
      if (k === 'chat_error') { setChat([u, { id: msgId++, role: 'app', text: COPY.chatError, status: 'error' }]); }
      if (k === 'chat_refusal') setChat([u, { id: msgId++, role: 'app', text: COPY.chatRefusal, status: 'error' }]);
    }
    return clear;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey]);

  function tickFrom(s: number) {
    let n = s;
    const tick = () => { n += 1; setElapsed(n); later(1000, tick); };
    later(1000, tick);
  }
  function errFor(k: string): ProposalError {
    const text = { retries_exhausted: COPY.retriesExhausted, timeout: COPY.timeout, invalid_schema: COPY.invalidSchema, refusal: COPY.refusal }[k]!;
    return { kind: k as ProposalError['kind'], text };
  }

  const actions = {
    setIngredients: (v: string) => { setIngredients(v); setInputError(null); },
    toggleAllergen: (a: string) => setProfile((p) => { const n = new Set(p); n.has(a) ? n.delete(a) : n.add(a); return n; }),
    propose: () => {
      if (limit) return;
      const t = ingredients.trim();
      if (!t) return setInputError(COPY.inputEmpty);
      if (t.length > MAX_INPUT) return setInputError(COPY.inputLong(t.length, MAX_INPUT));
      clear(); setProposalError(null); setAllDiscarded(false); setDiscarded(0);
      setPhase('loading'); setElapsed(0); setRetry(null); tickFrom(0);
      later(2200, () => { clear(); setPhase('proposals'); setProposals(base); });
    },
    stopProposals: () => { clear(); setPhase('input'); },
    choose: (c: Card) => { setCard(c); setChat([]); setChanged(new Set()); setPhase('recipe'); },
    backToProposals: () => { clear(); setStreaming(false); setCardPending(false); setPhase('proposals'); setChat([]); },
    editList: () => { setPhase('input'); setAllDiscarded(false); },
    setDraft,
    send: (text?: string) => {
      const t = (text ?? draft).trim();
      if (!t || streaming || limit || !card) return;
      const u: Msg = { id: msgId++, role: 'user', text: t };
      const a: Msg = { id: msgId++, role: 'assistant', text: '', status: 'streaming' };
      setChat((c) => [...c, u, a]); setDraft(''); setStreaming(true); setChanged(new Set());
      let i = 0;
      const step = () => {
        i += 6;
        setChat((c) => c.map((m) => (m.id === a.id ? { ...m, text: STREAM_TEXT.slice(0, i) } : m)));
        if (i < STREAM_TEXT.length) later(60, step);
        else {
          setChat((c) => c.map((m) => (m.id === a.id ? { ...m, status: undefined } : m)));
          setStreaming(false); setCardPending(true);
          later(900, () => { const r = adapted(card); setCard(r.card); setChanged(new Set(r.changed)); setCardPending(false); });
        }
      };
      later(400, step);
    },
    stopChat: () => {
      clear(); setStreaming(false); setCardPending(false);
      setChat((c) => c.map((m) => (m.status === 'streaming' ? { ...m, status: 'stopped' } : m)));
    },
    retryChat: () => {
      // Retry re-sends the last user message; the incomplete reply drops out (#14).
      const lastUser = [...chat].reverse().find((m) => m.role === 'user');
      setChat((c) => c.filter((m) => !(m.status && m.status !== 'notApplied')).filter((m) => m.id !== lastUser?.id));
      if (lastUser) later(0, () => actions.send(lastUser.text));
    },
    retryProposals: () => { setProposalError(null); actions.propose(); },
  };

  return {
    phase, ingredients, profile, inputError, elapsed, retry, proposalError, proposals, discarded, allDiscarded,
    card, changed, chat, draft, streaming, cardPending, limit, ...actions,
  };
}
export type Proto = ReturnType<typeof useProto>;
