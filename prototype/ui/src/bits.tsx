// PROTOTYPE — throwaway. Small pieces the variants may reuse (not a shared layout).
import { useEffect } from 'react';
import { ALLERGY_ENTRIES, COPY, STATES, type Card, type Msg, type Proto } from './model';

export function Disclaimer({ compact }: { compact?: boolean }) {
  return <p className={compact ? 'disclaimer compact' : 'disclaimer'}>⚠︎ {COPY.disclaimer}</p>;
}

export function ProfileChecklist({ p, columns = 1 }: { p: Proto; columns?: number }) {
  return (
    <div>
      <div className="checklist" style={{ columns }}>
        {ALLERGY_ENTRIES.map((a) => (
          <label key={a} className={a.startsWith('Intolerancia') ? 'check lact' : 'check'}>
            <input type="checkbox" checked={p.profile.has(a)} onChange={() => p.toggleAllergen(a)} /> {a}
          </label>
        ))}
      </div>
      <p className="hint">{COPY.profileHelp} {COPY.profileDevice}</p>
    </div>
  );
}

/** haveStyle: 'split' = two lists (Tienes / Te falta); 'inline' = one list with a marker per line. */
export function RecipeCardView({ card, changed, haveStyle, pending, extras = true }: {
  card: Card; changed?: Set<string>; haveStyle: 'split' | 'inline'; pending?: boolean; extras?: boolean;
}) {
  const ch = changed ?? new Set<string>();
  const have = card.ingredients.filter((i) => i.have);
  const missing = card.ingredients.filter((i) => !i.have);
  const line = (i: Card['ingredients'][number]) => (
    <li key={i.name} className={ch.has('ing:' + i.name) ? 'changed' : ''}>
      {haveStyle === 'inline' && <span className={i.have ? 'tag have' : 'tag miss'}>{i.have ? 'tienes' : 'falta'}</span>}
      <b>{i.qty}</b> {i.name}
    </li>
  );
  return (
    <article className={pending ? 'card pending' : 'card'}>
      {pending && <div className="pendingbar">{COPY.cardPending}</div>}
      <h2>{card.name}</h2>
      <p className="meta">
        <span className={ch.has('minutes') ? 'changed' : ''}>⏱ {card.minutes} min</span> ·{' '}
        <span className={ch.has('servings') ? 'changed' : ''}>🍽 {card.servings} raciones</span>
      </p>
      {ch.size > 0 && <p className="updated">Ficha actualizada · los cambios están resaltados</p>}
      {haveStyle === 'split' ? (
        <div className="split">
          <div><h3>Tienes ({have.length})</h3><ul>{have.map(line)}</ul></div>
          <div><h3>Te falta ({missing.length})</h3><ul className="missing">{missing.map(line)}</ul></div>
        </div>
      ) : (
        <><h3>Ingredientes</h3><ul>{card.ingredients.map(line)}</ul></>
      )}
      <h3>Pasos</h3>
      <ol>{card.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="allergens"><b>Alérgenos:</b> {card.allergens.length ? card.allergens.join(', ') : 'ninguno detectado'}</p>
      {extras && <Disclaimer compact />}
      {extras && (
        <div className="extras">
          <button className="ghost" title="Stretch: favoritas">☆ Guardar</button>
          <button className="ghost" title="Stretch: lista de la compra">🛒 Añadir lo que falta a la lista</button>
        </div>
      )}
    </article>
  );
}

export function MiniCard({ card, onChoose }: { card: Card; onChoose: () => void }) {
  const miss = card.ingredients.filter((i) => !i.have);
  return (
    <button className="mini" onClick={onChoose}>
      <b>{card.name}</b>
      <span className="meta">⏱ {card.minutes} min · 🍽 {card.servings}</span>
      <span className="meta">Te falta: {miss.length ? miss.map((m) => m.name).join(', ') : 'nada'}</span>
      <span className="meta">Alérgenos: {card.allergens.join(', ') || '—'}</span>
    </button>
  );
}

export function Bubble({ m, onRetry }: { m: Msg; onRetry: () => void }) {
  const cls = `bubble ${m.role} ${m.status ?? ''}`;
  return (
    <div className={cls}>
      <div className="text">{m.text}{m.status === 'streaming' && <span className="caret">▍</span>}</div>
      {(m.status === 'stopped' || m.status === 'cut') && (
        <div className="incomplete">
          {m.status === 'stopped' ? COPY.chatStopped : COPY.chatCut} <button className="link" onClick={onRetry}>Reintentar</button>
        </div>
      )}
      {m.status === 'error' && <button className="link" onClick={onRetry}>Reintentar</button>}
    </div>
  );
}

export function Composer({ p }: { p: Proto }) {
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); p.send(); }}>
      <input
        value={p.draft} maxLength={500} disabled={!!p.limit}
        placeholder="Pide un cambio: «sin horno», «para 6 personas», «versión vegana»…"
        onChange={(e) => p.setDraft(e.target.value)}
      />
      {p.streaming ? (
        <button type="button" className="stop" onClick={p.stopChat}>■ Detener</button>
      ) : (
        <button type="submit" disabled={!!p.limit || !p.draft.trim()}>Enviar</button>
      )}
    </form>
  );
}

export function LimitBanner({ p }: { p: Proto }) {
  if (!p.limit) return null;
  return <div className="banner warn">⏳ {p.limit.text}</div>;
}

export function Switcher({ variants, current, setVariant, state, setState }: {
  variants: [string, string][]; current: string; setVariant: (v: string) => void; state: string; setState: (s: string) => void;
}) {
  const idx = Math.max(0, variants.findIndex(([k]) => k === current));
  const go = (d: number) => setVariant(variants[(idx + d + variants.length) % variants.length][0]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });
  if (!import.meta.env.DEV) return null;
  return (
    <div className="switcher">
      <button onClick={() => go(-1)}>←</button>
      <span>{variants[idx][0]} ({variants[idx][1]})</span>
      <button onClick={() => go(1)}>→</button>
      <select value={state} onChange={(e) => setState(e.target.value)}>
        {Object.entries(STATES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </div>
  );
}
