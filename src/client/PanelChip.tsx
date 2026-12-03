export interface PanelChipProps {
  label: string;
  /** The id of the panel the chip opens. */
  controls: string;
  open: boolean;
  onToggle: () => void;
}

/** A header chip that opens one of the side panels: a drawer on narrow screens. */
export function PanelChip({ label, controls, open, onToggle }: PanelChipProps) {
  return (
    <button
      type="button"
      className="mesa-profile-chip"
      aria-controls={controls}
      aria-expanded={open}
      onClick={onToggle}
    >
      {label}
    </button>
  );
}
