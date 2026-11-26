import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

type StripTint = "blue" | "mint" | "scarlet";

type Props = {
  open: boolean;
  onClose: () => void;
  label: string;
  stripTint: StripTint;
  illustration: ReactNode;
  children: ReactNode;
};

export function Modal({
  open,
  onClose,
  label,
  stripTint,
  illustration,
  children,
}: Props) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={`modal-strip modal-strip-${stripTint}`} aria-hidden="true">
          {illustration}
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
