import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  cuerpoEventoOutlook,
  esEventoCancelado,
  filaDesdeEventoOutlook,
  type FilaAgendaDesdeOutlook,
} from "./outlook-mapping";

const LIMITE_ENVIOS = 50;

export const iniciarConexionOutlookFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((entrada: { origin: string }) => ({ origin: entrada.origin }))
  .handler(async ({ data, context }) => {
    const { construirUrlAuthOutlook } = await import("./outlook.server");
    const redirectUri = `${data.origin.replace(/\/$/, "")}/configuracion`;
    return { url: construirUrlAuthOutlook(redirectUri, context.userId) };
  });

export const completarConexionOutlookFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((entrada: { code: string; origin: string }) => ({ code: entrada.code, origin: entrada.origin }))
  .handler(async ({ data, context }) => {
    const { vincularCuentaOutlook } = await import("./outlook.server");
    const redirectUri = `${data.origin.replace(/\/$/, "")}/configuracion`;
    const email = await vincularCuentaOutlook(context.userId, data.code, redirectUri);
    return { email };
  });

export const desconectarOutlookFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("configuracion_aplicacion")
      .update({ outlook_email: "", outlook_refresh_token: "" } as never)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const estadoOutlookFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("configuracion_aplicacion")
      .select("outlook_email")
      .eq("user_id", context.userId)
      .maybeSingle();
    const email = (data as { outlook_email?: string } | null)?.outlook_email || "";
    return { conectado: Boolean(email), email };
  });

export const sincronizarOutlook = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((entrada: { desde: string; hasta: string }) => ({ desde: entrada.desde, hasta: entrada.hasta }))
  .handler(async ({ data, context }) => {
    const desde = new Date(data.desde);
    const hasta = new Date(data.hasta);
    if (Number.isNaN(desde.getTime()) || Number.isNaN(hasta.getTime()) || hasta <= desde) {
      throw new Error("El rango de fechas no es válido");
    }
    const desdeISO = desde.toISOString();
    const hastaISO = hasta.toISOString();
    const { supabase, userId } = context;
    const { listarEventosOutlook, crearEventoOutlook } = await import("./outlook.server");

    const { data: actuales, error: errorLista } = await supabase
      .from("agenda_eventos")
      .select("id, titulo, tipo_evento, tramite_id, fecha_inicio, fecha_fin, notas_visita, outlook_id")
      .eq("user_id", userId);
    if (errorLista) throw new Error(errorLista.message);

    const enRango = (iso: string) => iso >= desdeISO && iso <= hastaISO;
    const yaTraidos = new Set((actuales ?? []).map((e) => e.outlook_id).filter(Boolean) as string[]);

    // 1) De Outlook a la Agenda
    const compromisos = await listarEventosOutlook(desde, hasta, userId);
    const nuevas = compromisos
      .filter((ev) => !esEventoCancelado(ev) && !yaTraidos.has(ev.id))
      .map(filaDesdeEventoOutlook)
      .filter((f): f is FilaAgendaDesdeOutlook => !!f && enRango(f.fecha_inicio));
    if (nuevas.length) {
      const { error } = await supabase.from("agenda_eventos").insert(nuevas);
      if (error) throw new Error(error.message);
    }

    // 2) De la Agenda a Outlook
    const pendientes = (actuales ?? [])
      .filter((e) => !e.outlook_id && !e.tramite_id && enRango(e.fecha_inicio) && e.titulo.trim())
      .slice(0, LIMITE_ENVIOS);
    let enviados = 0;
    for (const e of pendientes) {
      const creado = await crearEventoOutlook(cuerpoEventoOutlook(e), userId);
      if (!creado?.id) continue;
      const { error } = await supabase.from("agenda_eventos").update({ outlook_id: creado.id }).eq("id", e.id);
      if (error) throw new Error(error.message);
      enviados++;
    }

    return { traidos: nuevas.length, enviados, vistos: compromisos.length };
  });
