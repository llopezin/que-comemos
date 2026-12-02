// PROTOTYPE — throwaway, never merged. Ticket #8 "What the app looks like".
// Three layouts via ?variant=A|B|C, each driven through every degraded state via ?state=<key>.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Switcher } from './bits';
import { useProto } from './model';
import { VariantA, nameA } from './VariantA';
import { VariantB, nameB } from './VariantB';
import { VariantC, nameC } from './VariantC';

const VARIANTS: [string, string][] = [['A', nameA], ['B', nameB], ['C', nameC]];

function App() {
  const q = new URLSearchParams(location.search);
  const [variant, setV] = useState(q.get('variant') ?? 'A');
  const [state, setS] = useState(q.get('state') ?? 'ok');
  const sync = (v: string, s: string) => {
    const u = new URL(location.href); u.searchParams.set('variant', v); u.searchParams.set('state', s);
    history.replaceState(null, '', u);
  };
  const p = useProto(state);
  return (
    <>
      {variant === 'A' && <VariantA p={p} />}
      {variant === 'B' && <VariantB p={p} />}
      {variant === 'C' && <VariantC p={p} />}
      <Switcher variants={VARIANTS} current={variant} state={state}
        setVariant={(v) => { setV(v); sync(v, state); }}
        setState={(s) => { setS(s); sync(variant, s); }} />
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
