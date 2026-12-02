// PROTOTYPE — Variant B "Mesa de trabajo": persistent left sidebar (profile always visible + list),
// main area shows a grid of proposals; choosing splits main into card | chat side by side.
// Errors = a status strip at the top of the main area. Have/Missing = inline tag per line.
// Disclaimer = fixed under the app header, always on screen.
import { Bubble, Composer, Disclaimer, LimitBanner, ProfileChecklist, RecipeCardView } from './bits';
import { COPY, MAX_INPUT, type Proto } from './model';

export const nameB = 'Mesa de trabajo';

export function VariantB({ p }: { p: Proto }) {
  return (
    <div className="vb">
      <header className="vb-head"><h1>¿Qué cocino con esto?</h1><Disclaimer compact /></header>
      <aside className="vb-side">
        <h3>Lo que tienes</h3>
        <textarea rows={6} value={p.ingredients} onChange={(e) => p.setIngredients(e.target.value)}
          placeholder="2 huevos, medio calabacín, arroz…" />
        <div className="row">
          <span className={p.ingredients.length > MAX_INPUT ? 'count over' : 'count'}>{p.ingredients.length}/{MAX_INPUT}</span>
          {p.phase === 'loading'
            ? <button className="stop" onClick={p.stopProposals}>■ Detener</button>
            : <button className="primary" onClick={p.propose} disabled={!!p.limit}>{p.phase === 'input' ? 'Proponer recetas' : 'Proponer otras'}</button>}
        </div>
        {p.inputError && <div className="banner error">{p.inputError}</div>}
        <h3>Alergias e intolerancias</h3>
        <ProfileChecklist p={p} />
      </aside>

      <main className="vb-main">
        <LimitBanner p={p} />
        {p.proposalError && (
          <div className="banner error">{p.proposalError.text} <button onClick={p.retryProposals}>Reintentar</button></div>
        )}
        {p.phase === 'input' && !p.proposalError && <p className="placeholder">Escribe lo que tienes a la izquierda y te proponemos 2–4 recetas.</p>}
        {p.phase === 'loading' && (
          <>
            <div className={p.retry || p.elapsed >= 20 ? 'banner warn' : 'banner info'}>
              {p.retry ? COPY.retrying(p.retry.a, p.retry.m) : p.elapsed >= 20 ? COPY.slow(p.elapsed) : `Buscando recetas… ${p.elapsed} s`}
            </div>
            <div className="grid">{[1, 2, 3].map((i) => <div key={i} className="skeleton tall" />)}</div>
          </>
        )}
        {p.phase === 'proposals' && (p.allDiscarded ? (
          <div className="empty"><p>{COPY.allDiscarded}</p><p className="hint">Cambia la lista a la izquierda.</p></div>
        ) : (
          <>
            {p.discarded > 0 && <p className="discarded">{COPY.discarded(p.discarded)}</p>}
            <div className="grid">
              {p.proposals.map((c) => (
                <div key={c.id} className="vb-prop">
                  <RecipeCardView card={c} haveStyle="inline" extras={false} />
                  <button className="primary" onClick={() => p.choose(c)}>Cocinar esta</button>
                </div>
              ))}
            </div>
          </>
        ))}
        {p.phase === 'recipe' && p.card && (
          <>
            <div className="tabs">
              {p.proposals.map((c) => (
                <button key={c.id} className={c.id === p.card!.id ? 'tab on' : 'tab'}
                  title={COPY.newChat}
                  onClick={() => (c.id === p.card!.id ? null : p.choose(c))}>{c.name}</button>
              ))}
            </div>
            <div className="vb-split">
              <RecipeCardView card={p.card} changed={p.changed} haveStyle="inline" pending={p.cardPending} />
              <div className="vb-chat">
                <h3>Adáptala</h3>
                <p className="hint">{COPY.newChat}</p>
                <div className="thread">{p.chat.map((m) => <Bubble key={m.id} m={m} onRetry={p.retryChat} />)}</div>
                <Composer p={p} />
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
