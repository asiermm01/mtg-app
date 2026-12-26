// Instrucción de «Posible explicación» (APP-19, APP-25). La usan el botón «Explicar» (servidor) y la
// opción de copiarla a mano (web), para que ambas pidan exactamente lo mismo.

export function formatChangePct(bp: number): string {
  return `${bp > 0 ? '+' : ''}${(bp / 100).toFixed(1).replace('.', ',')} %`;
}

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
    `Explica por qué ${m.name}${m.setCode ? ` (${m.setCode.toUpperCase()})` : ''}, acabado ${m.finish}, ha variado ${formatChangePct(m.changeBasisPoints)} en ${m.windowDays} días.`,
    `1) Consulta get_card con cardId "${m.cardId}" (precios, historial, uso en Commander, reimpresiones) y get_trends si ayuda.`,
    '2) Busca en la web noticias recientes: prohibiciones, reimpresiones, spoilers, resultados de torneos o nuevos comandantes que la usen. Cita las fuentes.',
    '3) Dame hipótesis separando datos de interpretación, cada una con su evidencia y fiabilidad (confirmado, probable o posible). Si nada lo explica, dilo.',
    `4) Guarda el resultado con save_explanation (cardId "${m.cardId}", finish "${m.finish}", windowDays ${m.windowDays}, changePct ${(m.changeBasisPoints / 100).toFixed(1)}).`,
  ].join('\n');
}
