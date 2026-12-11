import { useEffect, useState } from 'react';

// Estrella de favorito por acabado (APP-10). Una carta puede ser favorita sin estar en la colección.

const FINISH_LABEL: Record<string, string> = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' };

export function FavoriteStars({ cardId, finishes }: { cardId: string; finishes: string[] }) {
  const [active, setActive] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/favorites/card/${encodeURIComponent(cardId)}`)
      .then((r) => r.json() as Promise<{ finishes: string[] }>)
      .then((r) => setActive(r.finishes))
      .catch(() => setActive([]));
  }, [cardId]);

  const toggle = async (finish: string) => {
    setError(null);
    const on = active.includes(finish);
    if (on && !window.confirm('¿Quitar de favoritos? Se borrarán también sus alertas.')) return;
    const res = on
      ? await fetch(`/api/favorites/${encodeURIComponent(cardId)}/${finish}?confirm=true`, {
          method: 'DELETE',
        })
      : await fetch('/api/favorites', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cardId, finish }),
        });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(body.error ?? 'No se pudo cambiar el favorito.');
      return;
    }
    setActive((a) => (on ? a.filter((f) => f !== finish) : [...a, finish]));
  };

  return (
    <div className="stars">
      {(finishes.length ? finishes : ['nonfoil']).map((f) => {
        const on = active.includes(f);
        return (
          <button
            key={f}
            type="button"
            className="ghost star"
            aria-pressed={on}
            onClick={() => toggle(f)}
          >
            <span aria-hidden="true">{on ? '★' : '☆'}</span>{' '}
            {on ? 'Favorito' : 'Añadir a favoritos'} · {FINISH_LABEL[f] ?? f}
          </button>
        );
      })}
      {error && <span className="message error">{error}</span>}
    </div>
  );
}
