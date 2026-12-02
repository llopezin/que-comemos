# PROTOTYPE (throwaway, never merged): ticket #8 "What the app looks like"

    cd prototype/ui && pnpm install && pnpm dev   # http://127.0.0.1:5188/

- `?variant=A|B|C` picks the layout: A "Paso a paso", B "Mesa de trabajo", C "Conversación".
- `?state=<key>` sets the fake server's outcome and jumps to that screen. The bottom bar has a picker. Keys are in `src/model.ts` (`STATES`).
- Screenshots are in `screens/` and named `<variant>-<state>.png`.
