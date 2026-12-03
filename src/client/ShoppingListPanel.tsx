import { useId } from "react";
import type { ShoppingListItem } from "./shopping-list";
import type { ShoppingListState } from "./useShoppingList";

export interface ShoppingListPanelProps {
  id: string;
  open: boolean;
  list: ShoppingListState;
  onClose: () => void;
}

/** The shopping list: a side panel on desktop, a drawer on mobile. */
export function ShoppingListPanel({ id, open, list, onClose }: ShoppingListPanelProps) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className="side-panel drawer-open" hidden={!open}>
      <h2 id={headingId}>Lista de la compra</h2>
      {list.items.length === 0 ? (
        <p className="side-panel-empty">Tu lista está vacía</p>
      ) : (
        <>
          <ul className="shopping-list">
            {list.items.map((item) => (
              <li key={item.key} className={item.checked ? "shopping-item-done" : undefined}>
                <label>
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={() => {
                      list.toggle(item.key);
                    }}
                  />
                  {itemText(item)}
                </label>
                <button
                  type="button"
                  className="shopping-remove"
                  aria-label={`Quitar ${item.name}`}
                  onClick={() => {
                    list.remove(item.key);
                  }}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="shopping-clear" onClick={list.clear}>
            Vaciar lista
          </button>
        </>
      )}
      <p className="allergy-note">Tu lista solo se guarda en este navegador.</p>
      <button type="button" className="drawer-close" onClick={onClose}>
        Cerrar
      </button>
    </section>
  );
}

/** «Cebolla: 1 ud (Tortilla) · 2 ud (Sofrito)». */
function itemText(item: ShoppingListItem): string {
  const quantities = item.sources.map(({ recipe, quantity }) => `${quantity} (${recipe})`);
  return `${item.name}: ${quantities.join(" · ")}`;
}
