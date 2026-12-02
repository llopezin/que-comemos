// PROTOTYPE — Variant C "Conversación": the whole app is one thread. The ingredient list is the
// first message; proposals arrive as a row of mini-cards inside the thread; errors are app messages
// in the thread. The chosen card is pinned in a right panel. Profile = header chip opening a drawer.
// Disclaimer lives at the foot of the pinned card.
import { useState } from 'react';
import { Bubble, Composer, Disclaimer, LimitBanner, MiniCard, ProfileChecklist, RecipeCardView } from './bits';
import { COPY, MAX_INPUT, type Proto } from './model';

export const nameC = 'Conversación';

export function VariantC({ p }: { p: Proto }) {
  const [drawer, setDrawer] = useState(false);
  const started = p.phase !== 'input' || !!p.proposalError;
  return (
    <div className="vc">
      <header className="vc-head">
        <h1>¿Qué cocino con esto?</h1>
        <button className="chip" onClick={() => setDrawer(true)}>
          Alergias: {[...p.profile].join(', ') || 'ninguna'} ✎
        </button>
      </header>
      {drawer && (
        <div className="drawer-bg" onClick={() => setDrawer(false)}>
          <div className="drawer" onClick={(e) => e.stopPropagation()}>
            <h3>Alergias e intolerancias</h3>
            <ProfileChecklist p={p} />
            <button className="primary" onClick={() => setDrawer(false)}>Listo</button>
          </div>
        </div>
      )}
      <div className={p.phase === 'recipe' ? 'vc-body with-pin' : 'vc-body'}>
        <div className="vc-thread">
          <LimitBanner p={p} />
          {!started && <p className="placeholder">Cuéntame qué tienes en casa y te propongo 2–4 recetas.</p>}
          {started && <div className="bubble user"><div className="text">{p.ingredients}</div></div>}
          {p.phase === 'loading' && (
            <div className="bubble assistant">
              <div className="text">
                <span className="dots">● ● ●</span>{' '}
                {p.retry ? COPY.retrying(p.retry.a, p.retry.m) : p.elapsed >= 20 ? COPY.slow(p.elapsed) : `Pensando recetas… ${p.elapsed} s`}
              </div>
              <button className="stop small" onClick={p.stopProposals}>■ Detener</button>
            </div>
          )}
          {p.proposalError && (
            <div className="bubble app error"><div className="text">{p.proposalError.text}</div>
              <button className="link" onClick={p.retryProposals}>Reintentar</button></div>
          )}
          {(p.phase === 'proposals' || p.phase === 'recipe') && (
            p.allDiscarded ? (
              <div className="bubble app error"><div className="text">{COPY.allDiscarded}</div>
                <button className="link" onClick={p.editList}>Editar la lista</button></div>
            ) : (
              <div className="bubble assistant wide">
                <div className="text">Con eso puedes hacer:</div>
                {p.discarded > 0 && <p className="discarded">{COPY.discarded(p.discarded)}</p>}
                <div className="carousel">
                  {p.proposals.map((c) => (
                    <div key={c.id} className={p.card?.id === c.id && p.phase === 'recipe' ? 'sel' : ''}>
                      <MiniCard card={c} onChoose={() => p.choose(c)} />
                    </div>
                  ))}
                </div>
              </div>
            )
          )}
          {p.phase === 'recipe' && p.card && (
            <>
              <div className="divider">Conversación sobre «{p.card.name}» · {COPY.newChat}</div>
              {p.chat.map((m) => <Bubble key={m.id} m={m} onRetry={p.retryChat} />)}
            </>
          )}
          <div className="vc-input">
            {p.phase === 'recipe' ? <Composer p={p} /> : (
              <form className="composer" onSubmit={(e) => { e.preventDefault(); p.propose(); }}>
                <textarea rows={2} value={p.ingredients} onChange={(e) => p.setIngredients(e.target.value)}
                  placeholder="2 huevos, medio calabacín, arroz…" />
                {p.phase === 'loading' ? <button type="button" className="stop" onClick={p.stopProposals}>■ Detener</button>
                  : <button type="submit" disabled={!!p.limit}>Proponer</button>}
              </form>
            )}
            {p.inputError && <div className="banner error">{p.inputError}</div>}
            {p.phase !== 'recipe' && <span className={p.ingredients.length > MAX_INPUT ? 'count over' : 'count'}>{p.ingredients.length}/{MAX_INPUT}</span>}
          </div>
        </div>
        {p.phase === 'recipe' && p.card && (
          <aside className="vc-pin">
            <RecipeCardView card={p.card} changed={p.changed} haveStyle="split" pending={p.cardPending} />
            <Disclaimer />
          </aside>
        )}
      </div>
    </div>
  );
}
