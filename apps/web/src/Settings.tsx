import { formatMoney } from '@mtg/shared';
import { useEffect, useState } from 'react';

// Ajustes (transversal): límite de gasto de IA (D3), modelo, resaltado (D7) y precio mínimo guardado (D8).

interface Settings {
  manaboxFolder: string;
  aiMode: 'claude' | 'api';
  aiMonthlyLimitCents: number;
  aiDefaultModel: string;
  highlightAbsChangeCents: number;
  priceMinCents: number;
}

export function SettingsPanel() {
  const [s, setS] = useState<Settings | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [spent, setSpent] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/settings')
      .then((r) => r.json() as Promise<{ settings: Settings; models: string[] }>)
      .then((r) => {
        setS(r.settings);
        setModels(r.models);
      })
      .catch(() => setS(null));
    fetch('/api/ai/budget')
      .then((r) => r.json() as Promise<{ spentCents: number }>)
      .then((r) => setSpent(r.spentCents))
      .catch(() => setSpent(null));
  }, []);

  const save = async (patch: Partial<Settings>) => {
    const res = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setMessage(body.error ?? 'No se pudo guardar.');
      return;
    }
    setS((x) => (x ? { ...x, ...patch } : x));
    setMessage('Guardado.');
  };

  const euros = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
  const toCents = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);

  if (!s) return null;
  return (
    <section className="panel" aria-label="Ajustes">
      <h2>Ajustes</h2>
      <fieldset className="ai-mode">
        <legend>Cómo se usa la IA</legend>
        <label>
          <input
            type="radio"
            name="aiMode"
            checked={s.aiMode === 'claude'}
            onChange={() => save({ aiMode: 'claude' })}
          />
          Con mi plan de Claude (recomendado): «Explicar» lo hace aquí mismo con Claude Code; los
          demás botones copian una instrucción para la app de Claude. Sin coste extra.
        </label>
        <label>
          <input
            type="radio"
            name="aiMode"
            checked={s.aiMode === 'api'}
            onChange={() => save({ aiMode: 'api' })}
          />
          Avanzado: API de pago desde la app (necesita ANTHROPIC_API_KEY en .env y usa el límite
          mensual).
        </label>
      </fieldset>
      <div className="form-grid">
        <label className="field">
          Límite mensual de IA (€)
          <input
            inputMode="decimal"
            defaultValue={euros(s.aiMonthlyLimitCents)}
            onBlur={(e) => {
              const c = toCents(e.target.value);
              if (Number.isInteger(c) && c >= 0 && c !== s.aiMonthlyLimitCents)
                save({ aiMonthlyLimitCents: c });
            }}
          />
        </label>
        <label className="field">
          Modelo de IA
          <select
            value={s.aiDefaultModel}
            onChange={(e) => save({ aiDefaultModel: e.target.value })}
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
                {m.includes('haiku') ? ' (el más barato)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Resaltar cambios desde (€ por unidad)
          <input
            inputMode="decimal"
            defaultValue={euros(s.highlightAbsChangeCents)}
            onBlur={(e) => {
              const c = toCents(e.target.value);
              if (Number.isInteger(c) && c >= 0 && c !== s.highlightAbsChangeCents)
                save({ highlightAbsChangeCents: c });
            }}
          />
        </label>
        <label className="field">
          Guardar precios de cartas desde (€)
          <input
            inputMode="decimal"
            defaultValue={euros(s.priceMinCents)}
            onBlur={(e) => {
              const c = toCents(e.target.value);
              if (Number.isInteger(c) && c >= 0 && c !== s.priceMinCents)
                save({ priceMinCents: c });
            }}
          />
        </label>
      </div>
      <label className="field wide">
        Carpeta de ManaBox (donde exportas el CSV desde el móvil)
        <input
          defaultValue={s.manaboxFolder}
          placeholder="p. ej. C:\Users\yo\Google Drive\ManaBox o ~/Library/Mobile Documents/…"
          onBlur={(e) => {
            if (e.target.value !== s.manaboxFolder) save({ manaboxFolder: e.target.value.trim() });
          }}
        />
      </label>
      <p className="hint">
        {spent !== null ? `Este mes llevas ${formatMoney(spent)} de IA. ` : ''}La IA nunca se
        ejecuta sola: solo cuando tú lo pides. En modo API ves antes el coste estimado. El precio
        mínimo se aplica a partir de la próxima actualización de precios.
      </p>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
