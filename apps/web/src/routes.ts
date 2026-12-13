// Mapa de navegación de la app (SPEC.md, sección 3). La ruta vive en el hash de la URL
// (#/realidad/coleccion) para no depender de un enrutador ni de configuración del servidor.

export type Mode = 'realidad' | 'ficcion';

export interface Section {
  id: string;
  mode: Mode;
  /** Código de la función en SPEC.md (R1, F2…), o null para secciones transversales. */
  code: string | null;
  label: string;
  description: string;
  /** true cuando la sección ya funciona; false muestra el estado «en construcción». */
  ready: boolean;
}

export const SECTIONS: Section[] = [
  {
    id: 'cartas',
    mode: 'realidad',
    code: null,
    label: 'Buscar cartas',
    description: 'Busca cualquier carta y consulta sus dos precios y su historial.',
    ready: true,
  },
  {
    id: 'coleccion',
    mode: 'realidad',
    code: 'R1',
    label: 'Colección',
    description: 'Tus cartas, su valor total y la plusvalía.',
    ready: true,
  },
  {
    id: 'importar',
    mode: 'realidad',
    code: 'R2',
    label: 'Importar CSV',
    description: 'Importa tu colección desde ManaBox, con vista previa antes de confirmar.',
    ready: true,
  },
  {
    id: 'revision',
    mode: 'realidad',
    code: 'R3',
    label: 'Revisión de precios',
    description:
      'Guarda el precio de tu colección, favoritos y proxies cuando lo pidas y compara revisiones.',
    ready: true,
  },
  {
    id: 'variaciones',
    mode: 'realidad',
    code: 'R4',
    label: 'Mayores variaciones',
    description: 'Subidas y bajadas en 7, 30 y 180 días.',
    ready: true,
  },
  {
    id: 'favoritos',
    mode: 'realidad',
    code: 'R5',
    label: 'Favoritos',
    description: 'Cartas que sigues, con alertas de precio.',
    ready: true,
  },
  {
    id: 'proxies',
    mode: 'realidad',
    code: 'R6',
    label: 'Proxies a comprar',
    description: 'Cartas que juegas con proxy y su precio objetivo.',
    ready: true,
  },
  {
    id: 'tendencias',
    mode: 'realidad',
    code: 'R7',
    label: 'Tendencias de uso',
    description: 'Popularidad de cartas en Commander y cuota de arquetipos a lo largo del tiempo.',
    ready: true,
  },
  {
    id: 'resumenes',
    mode: 'realidad',
    code: 'R8',
    label: 'Resúmenes',
    description: 'Semana, mes y medio año: variaciones y tendencias.',
    ready: true,
  },
  {
    id: 'vendibles',
    mode: 'realidad',
    code: 'R9',
    label: 'Cartas vendibles',
    description: 'Tus repetidas: ventas fuertes para Cardmarket y lotes de bulk.',
    ready: true,
  },
  {
    id: 'datos',
    mode: 'realidad',
    code: null,
    label: 'Datos y ajustes',
    description:
      'Actualiza el catálogo y los precios cuando quieras; trabajos automáticos, copias y ajustes.',
    ready: true,
  },
  {
    id: 'simulaciones',
    mode: 'ficcion',
    code: 'F1',
    label: 'Simulaciones',
    description: 'Operaciones imaginarias evaluadas a 2, 6 y 12 semanas con comisiones.',
    ready: true,
  },
  {
    id: 'especulacion',
    mode: 'ficcion',
    code: 'F2',
    label: 'Especulación',
    description: 'Probabilidad de subida o bajada, con el acierto histórico.',
    ready: true,
  },
  {
    id: 'comparador',
    mode: 'ficcion',
    code: 'F3',
    label: 'Comparador de plataformas',
    description: 'Ingreso neto por plataforma para tus listas.',
    ready: true,
  },
  {
    id: 'chat',
    mode: 'ficcion',
    code: 'F4',
    label: 'Chat y escenarios',
    description: 'Pregunta por nichos y simula escenarios. Solo por orden tuya.',
    ready: true,
  },
  {
    id: 'cajas',
    mode: 'ficcion',
    code: 'F5',
    label: 'Cajas de sobres',
    description: 'Cuánto vale abrir una caja: valor esperado, simulación y ranking.',
    ready: true,
  },
];

export const DEFAULT_SECTION: Record<Mode, string> = {
  realidad: 'cartas',
  ficcion: 'simulaciones',
};

export interface Route {
  mode: Mode;
  section: Section;
}

/** Convierte el hash de la URL en una ruta válida; cualquier valor desconocido lleva al inicio. */
export function parseHash(hash: string): Route {
  const [modePart, sectionPart] = hash.replace(/^#\/?/, '').split('/');
  const mode: Mode = modePart === 'ficcion' ? 'ficcion' : 'realidad';
  const section =
    SECTIONS.find((s) => s.mode === mode && s.id === sectionPart) ??
    (SECTIONS.find((s) => s.mode === mode && s.id === DEFAULT_SECTION[mode]) as Section);
  return { mode, section };
}

export function hrefFor(mode: Mode, sectionId: string = DEFAULT_SECTION[mode]): string {
  return `#/${mode}/${sectionId}`;
}

export function sectionsOf(mode: Mode): Section[] {
  return SECTIONS.filter((s) => s.mode === mode);
}
