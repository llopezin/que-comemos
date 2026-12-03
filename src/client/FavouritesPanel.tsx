import type { Favourite } from "./favourites";
import { SidePanel } from "./SidePanel";
import type { FavouritesState } from "./useFavourites";

export interface FavouritesPanelProps {
  id: string;
  open: boolean;
  favourites: FavouritesState;
  /** Shows the Favourite in the main area. */
  onOpen: (favourite: Favourite) => void;
  onClose: () => void;
}

/** The Favourites: a side panel on desktop, a drawer on mobile. */
export function FavouritesPanel({ id, open, favourites, onOpen, onClose }: FavouritesPanelProps) {
  return (
    <SidePanel
      id={id}
      title="Favoritas"
      open={open}
      note="Tus favoritas solo se guardan en este navegador."
      onClose={onClose}
    >
      {favourites.items.length === 0 ? (
        <p className="side-panel-empty">Aún no tienes favoritas</p>
      ) : (
        <ul className="favourites-list">
          {favourites.items.map((favourite) => {
            const { id: favouriteId, card } = favourite;
            return (
              <li key={favouriteId}>
                <span className="favourite-summary">
                  {`${card.name} · ${String(card.minutes)} min · ${String(card.servings)} raciones`}
                </span>
                <button
                  type="button"
                  aria-label={`Abrir ${card.name}`}
                  onClick={() => {
                    onOpen(favourite);
                  }}
                >
                  Abrir
                </button>
                <button
                  type="button"
                  className="shopping-remove"
                  aria-label={`Quitar ${card.name}`}
                  onClick={() => {
                    favourites.remove(favouriteId);
                  }}
                >
                  ✕
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </SidePanel>
  );
}
