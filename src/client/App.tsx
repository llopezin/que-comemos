import type { Api } from "./api";

export interface AppProps {
  api: Api;
}

/** The "Mesa de trabajo": header, sidebar (Ingredient List, Allergy Profile) and main area. */
export function App(_props: AppProps) {
  return (
    <div className="mesa">
      <header className="mesa-header">
        <h1>¿Qué cocino con esto?</h1>
        {/* The Allergy Profile chip lands here. */}
        <div className="mesa-profile-chip" />
      </header>
      <aside className="mesa-sidebar">
        <section aria-labelledby="ingredient-list-heading">
          <h2 id="ingredient-list-heading">Lo que tienes</h2>
        </section>
        <section aria-labelledby="allergy-profile-heading">
          <h2 id="allergy-profile-heading">Alergias e intolerancias</h2>
        </section>
      </aside>
      <main className="mesa-main" />
    </div>
  );
}
