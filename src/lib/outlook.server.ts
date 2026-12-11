import type { EventoOutlook } from "./outlook-mapping";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

type Opciones = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Record<string, string | number>;
  body?: unknown;
  userId?: string;
};

function credsAppOutlook() {
  const clientId = process.env["OUTLOOK_CLIENT_ID"];
  const clientSecret = process.env["OUTLOOK_CLIENT_SECRET"];
  if (!clientId || !clientSecret) {
    throw new Error("Falta configurar OUTLOOK_CLIENT_ID y OUTLOOK_CLIENT_SECRET en el servidor");
  }
  return { clientId, clientSecret };
}

/** Genera la URL oficial de inicio de sesión de Microsoft para vincular la cuenta del usuario */
export function construirUrlAuthOutlook(redirectUri: string, state: string): string {
  const { clientId } = credsAppOutlook();
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: "offline_access Calendars.ReadWrite User.Read",
    state,
    prompt: "select_account",
  });
  return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
}

/** Canjea el código de Microsoft por un refresh_token permanente y lo guarda en el perfil del usuario */
export async function vincularCuentaOutlook(userId: string, code: string, redirectUri: string): Promise<string> {
  const { clientId, clientSecret } = credsAppOutlook();
  const res = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      scope: "offline_access Calendars.ReadWrite User.Read",
    }),
  });

  if (!res.ok) {
    const detalle = (await res.text()).slice(0, 300);
    throw new Error(`No se pudo completar la vinculación con Microsoft: ${detalle}`);
  }

  const tokens = (await res.json()) as { access_token: string; refresh_token?: string };
  if (!tokens.refresh_token) {
    throw new Error("Microsoft no devolvió un token de renovación. Revisa el permiso offline_access.");
  }

  // Obtener el correo de la cuenta de Outlook recién conectada
  const perfilRes = await fetch(`${GRAPH_BASE}/me?$select=mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  const perfil = perfilRes.ok
    ? ((await perfilRes.json()) as { mail?: string; userPrincipalName?: string })
    : {};
  const correoOutlook = perfil.mail || perfil.userPrincipalName || "Cuenta vinculada";

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin
    .from("configuracion_aplicacion")
    .upsert(
      {
        user_id: userId,
        outlook_email: correoOutlook,
        outlook_refresh_token: tokens.refresh_token,
      } as never,
      { onConflict: "user_id" }
    );
  if (error) throw new Error(error.message);

  return correoOutlook;
}

async function obtenerAccessTokenUsuario(userId?: string): Promise<string> {
  const { clientId, clientSecret } = credsAppOutlook();
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  let query = supabaseAdmin
    .from("configuracion_aplicacion")
    .select("outlook_refresh_token")
    .neq("outlook_refresh_token", "")
    .limit(1);

  if (userId) {
    query = supabaseAdmin
      .from("configuracion_aplicacion")
      .select("outlook_refresh_token")
      .eq("user_id", userId)
      .limit(1);
  }

  const { data } = await query.maybeSingle();
  const refreshToken = (data as { outlook_refresh_token?: string } | null)?.outlook_refresh_token;

  if (!refreshToken) {
    throw new Error("Aún no has conectado tu cuenta de Outlook. Ve a Configuración → Calendario de Outlook.");
  }

  const res = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
      scope: "offline_access Calendars.ReadWrite User.Read",
    }),
  });

  if (!res.ok) {
    const detalle = (await res.text()).slice(0, 300);
    throw new Error(`La sesión de Outlook caducó. Reconéctala desde Configuración (${detalle})`);
  }

  const tokens = (await res.json()) as { access_token: string; refresh_token?: string };
  if (tokens.refresh_token && userId) {
    await supabaseAdmin
      .from("configuracion_aplicacion")
      .update({ outlook_refresh_token: tokens.refresh_token } as never)
      .eq("user_id", userId);
  }

  return tokens.access_token;
}

async function graph<T>(ruta: string, op: Opciones = {}): Promise<T> {
  const token = await obtenerAccessTokenUsuario(op.userId);
  const url = new URL(GRAPH_BASE + ruta);
  for (const [clave, valor] of Object.entries(op.query ?? {})) {
    url.searchParams.set(clave, String(valor));
  }

  const respuesta = await fetch(url, {
    method: op.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Prefer: 'outlook.timezone="Europe/Madrid"',
      ...(op.body ? { "Content-Type": "application/json" } : {}),
    },
    body: op.body ? JSON.stringify(op.body) : null,
  });

  if (!respuesta.ok) {
    const detalle = (await respuesta.text()).slice(0, 300);
    throw new Error(`Outlook ha respondido ${respuesta.status}: ${detalle}`);
  }
  if (respuesta.status === 204) return undefined as T;
  return (await respuesta.json()) as T;
}

export async function listarEventosOutlook(desde: Date, hasta: Date, userId?: string): Promise<EventoOutlook[]> {
  const respuesta = await graph<{ value?: EventoOutlook[] }>("/me/calendarView", {
    userId,
    query: {
      startDateTime: desde.toISOString(),
      endDateTime: hasta.toISOString(),
      $orderby: "start/dateTime",
      $top: 100,
      $select: "id,subject,start,end,locations,bodyPreview",
    },
  });
  return respuesta.value ?? [];
}

export async function crearEventoOutlook(cuerpo: unknown, userId?: string): Promise<{ id: string } | null> {
  return await graph<{ id: string }>("/me/events", { method: "POST", body: cuerpo, userId });
}

export async function borrarEventoOutlook(id: string, userId?: string): Promise<void> {
  await graph<void>(`/me/events/${encodeURIComponent(id)}`, { method: "DELETE", userId });
}
