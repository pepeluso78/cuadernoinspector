import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";

async function obtenerUserId(supabase: SupabaseClient): Promise<string> {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user?.id) {
    throw new Error("Sesión no válida o caducada. Recarga la página e inicia sesión de nuevo.");
  }
  return data.user.id;
}

export const importarCorreosFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { importarCorreos } = await import("@/lib/correo.server");
    try {
      const userId = await obtenerUserId(context.supabase);
      return await importarCorreos(context.supabase, userId);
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
    const userId = await obtenerUserId(context.supabase);
    return await canjearCodigoGmail(userId, data.code, data.origin);
  });

export const desconectarGmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { desconectarCuentaGmail } = await import("@/lib/correo.server");
    const userId = await obtenerUserId(context.supabase);
    await desconectarCuentaGmail(userId);
    return { ok: true };
  });

export const estadoGmailFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { obtenerEstadoGmail } = await import("@/lib/correo.server");
    const userId = await obtenerUserId(context.supabase);
    return await obtenerEstadoGmail(userId);
  });
