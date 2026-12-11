// Llamadas directas a Microsoft Graph API para el calendario de Outlook / Hotmail.
import type { EventoOutlook } from "./outlook-mapping";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

type Opciones = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Record<string, string | number>;
  body?: unknown;
};

async function obtenerAccessTokenOutlook(): Promise<string> {
  const clientId = process.env["OUTLOOK_CLIENT_ID"];
  const clientSecret = process.env["OUTLOOK_CLIENT_SECRET"];
  const refreshToken = process.env["OUTLOOK_REFRESH_TOKEN"];

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      "Faltan las credenciales de Outlook (OUTLOOK_CLIENT_ID, OUTLOOK_CLIENT_SECRET, OUTLOOK_REFRESH_TOKEN) en Docker"
    );
  }

  const res = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
      scope: "offline_access Calendars.ReadWrite",
    }),
  });

  if (!res.ok) {
    const detalle = (await res.text()).slice(0, 300);
    throw new Error(`Error autenticando con Microsoft OAuth (${res.status}): ${detalle}`);
  }

  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function graph<T>(ruta: string, op: Opciones = {}): Promise<T> {
  const token = await obtenerAccessTokenOutlook();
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

/** Compromisos del calendario principal entre dos marcas (ambas en UTC). */
export async function listarEventosOutlook(desde: Date, hasta: Date): Promise<EventoOutlook[]> {
  const respuesta = await graph<{ value?: EventoOutlook[] }>("/me/calendarView", {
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

/** Crea un compromiso en el calendario principal y devuelve su identificador. */
export async function crearEventoOutlook(cuerpo: unknown): Promise<{ id: string } | null> {
  return await graph<{ id: string }>("/me/events", { method: "POST", body: cuerpo });
}

/** Quita un compromiso creado por la app del calendario de Outlook. */
export async function borrarEventoOutlook(id: string): Promise<void> {
  await graph<void>(`/me/events/${encodeURIComponent(id)}`, { method: "DELETE" });
}
