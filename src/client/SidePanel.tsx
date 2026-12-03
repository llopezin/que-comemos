import { useId, type ReactNode } from "react";

export interface SidePanelProps {
  id: string;
  title: string;
  open: boolean;
  /** What the panel says about where its data lives. */
  note: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * A panel opened from a header chip: a third column on desktop that leaves the
 * card and chat usable, the Allergy Profile's drawer on mobile.
 */
export function SidePanel({ id, title, open, note, onClose, children }: SidePanelProps) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className="side-panel drawer-open" hidden={!open}>
      <h2 id={headingId}>{title}</h2>
      {children}
      <p className="allergy-note">{note}</p>
      <button type="button" className="drawer-close" onClick={onClose}>
        Cerrar
      </button>
    </section>
  );
}
