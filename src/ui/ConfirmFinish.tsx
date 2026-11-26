interface Props {
  done: number;
  total: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmFinish({ done, total, onConfirm, onCancel }: Props) {
  const pending = done < total;
  return (
    <div class="backdrop" onClick={onCancel}>
      <div class="sheet" role="dialog" aria-label="Terminar entreno" onClick={(e) => e.stopPropagation()}>
        <div class="grab" />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <h2 style={{ fontSize: 22 }}>¿Terminar entreno?</h2>
          {pending && (
            <span class="hint" style={{ fontSize: 13 }}>
              Hiciste {done} de {total} ejercicios. Los que faltan no se registran.
            </span>
          )}
        </div>
        <button class="btn" onClick={onConfirm}>Terminar</button>
        <button class="btn plain" onClick={onCancel}>Seguir entrenando</button>
      </div>
    </div>
  );
}
