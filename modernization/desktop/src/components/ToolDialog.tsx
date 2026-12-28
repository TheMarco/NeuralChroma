import { useEffect, useRef, type ReactNode } from "react";

export function ToolDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="native-dialog everyday"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="dialog-header">
        <h2 className="dialog-title">{title}</h2>
        <button type="button" className="btn btn-ghost" onClick={close} aria-label="Close">
          ×
        </button>
      </div>
      <div className="dialog-body everyday-body">{children}</div>
    </dialog>
  );
}
