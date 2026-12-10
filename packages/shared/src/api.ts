import { z } from 'zod';

// Contratos de la API compartidos entre servidor y web.

export const HealthResponse = z.object({
  status: z.literal('ok'),
  version: z.string(),
  database: z.object({
    ok: z.boolean(),
    migrations: z.number().int().nonnegative(),
  }),
  /** Indica si hay clave de API configurada. Nunca se envía la clave. */
  aiConfigured: z.boolean(),
});

export type HealthResponse = z.infer<typeof HealthResponse>;
