import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const importarCorreosFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { importarCorreos } = await import("@/lib/correo.server");
    try {
      return await importarCorreos(context.supabase, context.user.id);
    } catch (e) {
      return {
        creados: 0,
        adjuntos: 0,
        errores: [] as string[],
        error: e instanceof Error ? e.message : "Error al leer el correo",
      };
    }
  });

export const iniciarConexionGmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { origin: string }) => data)
  .handler(async ({ data }) => {
    const { generarUrlAutorizacionGmail } = await import("@/lib/correo.server");
    return { url: generarUrlAutorizacionGmail(data.origin) };
  });

export const completarConexionGmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { code: string; origin: string }) => data)
  .handler(async ({ context, data }) => {
    const { canjearCodigoGmail } = await import("@/lib/correo.server");
    return await canjearCodigoGmail(context.user.id, data.code, data.origin);
  });

export const desconectarGmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { desconectarCuentaGmail } = await import("@/lib/correo.server");
    await desconectarCuentaGmail(context.user.id);
    return { ok: true };
  });

export const estadoGmailFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { obtenerEstadoGmail } = await import("@/lib/correo.server");
    return await obtenerEstadoGmail(context.user.id);
  });
