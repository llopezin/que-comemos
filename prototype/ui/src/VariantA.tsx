// PROTOTYPE — Variant A "Paso a paso": one narrow column, one screen per step.
// Profile = collapsible section above the list. Errors = inline banner where the action was.
// Have/Missing = two lists. Chat sits under the card on the same scroll.
import { useState } from 'react';
import { Bubble, Composer, Disclaimer, LimitBanner, MiniCard, ProfileChecklist, RecipeCardView } from './bits';
import { COPY, MAX_INPUT, type Proto } from './model';

export const nameA = 'Paso a paso';

export function VariantA({ p }: { p: Proto }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="va">
      <header className="va-head"><h1>¿Qué cocino con esto?</h1></header>
      <LimitBanner p={p} />

      {(p.phase === 'input' || p.phase === 'loading') && (
        <section>
          <details className="va-profile" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
            <summary>Tus alergias e intolerancias ({p.profile.size}): {[...p.profile].join(', ') || 'ninguna'}</summary>
            <ProfileChecklist p={p} columns={2} />
          </details>
          <label className="lbl" htmlFor="ing">¿Qué tienes en casa?</label>
          <textarea id="ing" rows={4} value={p.ingredients} onChange={(e) => p.setIngredients(e.target.value)}
            placeholder="2 huevos, medio calabacín, arroz…" disabled={p.phase === 'loading'} />
          <div className="row">
            <span className={p.ingredients.length > MAX_INPUT ? 'count over' : 'count'}>{p.ingredients.length}/{MAX_INPUT}</span>
            {p.phase === 'loading' ? (
              <button className="stop" onClick={p.stopProposals}>■ Detener</button>
            ) : (
              <button className="primary" onClick={p.propose} disabled={!!p.limit}>Proponer recetas</button>
            )}
          </div>
          {p.inputError && <div className="banner error">{p.inputError}</div>}
          {p.proposalError && (
            <div className="banner error">{p.proposalError.text} <button onClick={p.retryProposals}>Reintentar</button></div>
          )}
          {p.phase === 'loading' && (
            <div className="va-loading">
              <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
              <p className="hint">
                {p.retry ? COPY.retrying(p.retry.a, p.retry.m) : p.elapsed >= 20 ? COPY.slow(p.elapsed) : `Buscando recetas… ${p.elapsed} s`}
              </p>
            </div>
          )}
        </section>
      )}

      {p.phase === 'proposals' && (
        <section>
          <button className="link" onClick={p.editList}>← Cambiar la lista</button>
          {p.allDiscarded ? (
            <div className="empty">
              <p>{COPY.allDiscarded}</p>
              <button className="primary" onClick={p.editList}>Editar la lista</button>
            </div>
          ) : (
            <>
              <h2 className="sub">Con lo que tienes puedes hacer:</h2>
              {p.discarded > 0 && <p className="discarded">{COPY.discarded(p.discarded)}</p>}
              <div className="stack">{p.proposals.map((c) => <MiniCard key={c.id} card={c} onChoose={() => p.choose(c)} />)}</div>
            </>
          )}
          <Disclaimer />
        </section>
      )}

      {p.phase === 'recipe' && p.card && (
        <section>
          <button className="link" onClick={p.backToProposals}>← Volver a las propuestas</button>
          <span className="hint"> ({COPY.newChat})</span>
          <RecipeCardView card={p.card} changed={p.changed} haveStyle="split" pending={p.cardPending} />
          <Disclaimer />
          <h3>Adáptala</h3>
          <div className="thread">{p.chat.map((m) => <Bubble key={m.id} m={m} onRetry={p.retryChat} />)}</div>
          <Composer p={p} />
        </section>
      )}
    </div>
  );
}
