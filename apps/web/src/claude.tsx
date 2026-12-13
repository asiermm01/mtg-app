import { useEffect, useState } from 'react';

// APP-19: puente hacia la app de Claude. En modo «claude» los botones de IA no llaman a la API:
// copian una instrucción lista para pegar en la app de Claude, que usa el conector mtg-app para leer
// los datos y guardar el resultado aquí. Sin coste extra: va con el plan de Claude del usuario.

export type AiMode = 'claude' | 'api';

/** Modo de IA guardado en ajustes. Mientras carga devuelve null. */
export function useAiMode(): AiMode | null {
  const [mode, setMode] = useState<AiMode | null>(null);
  useEffect(() => {
    fetch('/api/settings')
      .then((r) => r.json() as Promise<{ settings: { aiMode?: AiMode } }>)
      .then((r) => setMode(r.settings.aiMode ?? 'claude'))
      .catch(() => setMode('claude'));
  }, []);
  return mode;
}

export const CONNECTOR_HINT =
  'Necesitas el conector mtg-app en la app de escritorio de Claude (guía en el README: npm run mcp:config).';

export function ClaudeHandoff({
  instruction,
  label = 'Hacerlo en Claude',
  onRefresh,
  refreshLabel = 'Ya está: ver resultado',
}: {
  instruction: string;
  label?: string;
  onRefresh?: () => void;
  refreshLabel?: string;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(instruction);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  };

  return (
    <div className="claude-handoff">
      <div className="actions">
        <button type="button" onClick={copy}>
          {label}
        </button>
        {onRefresh && (
          <button type="button" className="ghost" onClick={onRefresh}>
            {refreshLabel}
          </button>
        )}
      </div>
      <p className="muted" role="status">
        {status === 'copied'
          ? 'Instrucción copiada. Pégala en un chat de la app de Claude con el conector mtg-app activo; Claude guardará aquí el resultado.'
          : status === 'failed'
            ? 'No se pudo copiar automáticamente: selecciona el texto de abajo y cópialo.'
            : `Sin coste extra: lo hace la app de Claude con tu plan. ${CONNECTOR_HINT}`}
      </p>
      <details open={status === 'failed'}>
        <summary>Ver instrucción</summary>
        <pre className="instruction">{instruction}</pre>
      </details>
    </div>
  );
}

const PCT = (bp: number) => `${bp > 0 ? '+' : ''}${(bp / 100).toFixed(1).replace('.', ',')} %`;

export function explainInstruction(m: {
  cardId: string;
  name: string;
  setCode?: string;
  finish: string;
  changeBasisPoints: number;
  windowDays: number;
}): string {
  return [
    'Usa el conector mtg-app.',
    `Explica por qué ${m.name}${m.setCode ? ` (${m.setCode.toUpperCase()})` : ''}, acabado ${m.finish}, ha variado ${PCT(m.changeBasisPoints)} en ${m.windowDays} días.`,
    `1) Consulta get_card con cardId "${m.cardId}" (precios, historial, uso en Commander, reimpresiones) y get_trends si ayuda.`,
    '2) Busca en la web noticias recientes: prohibiciones, reimpresiones, spoilers, resultados de torneos o nuevos comandantes que la usen. Cita las fuentes.',
    '3) Dame hipótesis separando datos de interpretación, cada una con su evidencia y fiabilidad (confirmado, probable o posible). Si nada lo explica, dilo.',
    `4) Guarda el resultado con save_explanation (cardId "${m.cardId}", finish "${m.finish}", windowDays ${m.windowDays}, changePct ${(m.changeBasisPoints / 100).toFixed(1)}).`,
  ].join('\n');
}

export function summaryInstruction(s: { id: number; period: string }): string {
  return [
    'Usa el conector mtg-app.',
    `Analiza el resumen ${s.id} (${s.period}): léelo con get_summaries id ${s.id}.`,
    '1) Redacta un análisis breve en español usando solo cifras del resumen; separa datos de interpretación.',
    '2) Si lo ves justificado, propón hasta 5 recomendaciones (comprar, vender o mantener) con motivo, horizonte (2, 6, 12 o 26 semanas), riesgos (reimpresión, prohibición, liquidez, comisiones) y fiabilidad.',
    '3) Recuerda que el objetivo es costear el hobby, no maximizar ingresos, y que solo interesan cartas de 1 € o más.',
    `4) Guárdalo con save_summary_analysis (summaryId ${s.id}).`,
  ].join('\n');
}

export function scenarioInstruction(text: string): string {
  return [
    'Usa el conector mtg-app.',
    `Escenario: «${text.trim()}»`,
    '1) Interprétalo y, si hace falta, verifica en la web que es real (spoiler, prohibición, reimpresión).',
    '2) Busca las cartas afectadas con search_scryfall (y get_card para precios). Máximo 15 cartas, cada una con su evidencia (la búsqueda o la fuente) y fiabilidad.',
    '3) Indica si subirían o bajarían y por qué; no incluyas cartas sin evidencia.',
    '4) Guárdalo con save_scenario. No crees predicciones salvo que yo lo pida.',
  ].join('\n');
}

export function chatInstruction(question: string): string {
  return [
    'Usa el conector mtg-app para responder con datos de mi colección y precios.',
    question.trim() || '(escribe aquí tu pregunta)',
  ].join('\n');
}
