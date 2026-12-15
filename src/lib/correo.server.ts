import { correoATramite } from "@/lib/correo-parse";
import { adjuntosCorreo, decodificarAdjunto, type CorreoParte } from "@/lib/correo-adjuntos";
import { DOCUMENTOS_BUCKET, rutaDocumento } from "@/lib/documentos";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { asuntoValido, busquedaCorreo, CORREO_INICIAL } from "@/lib/correo-filtro";

const GATEWAY = "https://gmail.googleapis.com/gmail/v1";
const GMAIL_SCOPES = "https://www.googleapis.com/auth/gmail.readonly";

type Part = CorreoParte;

function credencialClienteGoogle() {
  const cid = process.env["GMAIL_CLIENT_ID"];
  const csec = process.env["GMAIL_CLIENT_SECRET"];
  if (!cid || !csec) {
    throw new Error("Faltan GMAIL_CLIENT_ID o GMAIL_CLIENT_SECRET en las variables de entorno del servidor.");
  }
  return { cid, csec };
}

export function generarUrlAutorizacionGmail(origin: string): string {
  const { cid } = credencialClienteGoogle();
  const redirectUri = `${origin.replace(/\/$/, "")}/configuracion`;
  const params = new URLSearchParams({
    client_id: cid,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES,
    access_type: "offline",
    prompt: "consent",
    state: "gmail",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function canjearCodigoGmail(
  userId: string,
  code: string,
  origin: string,
): Promise<{ email: string }> {
  const { cid, csec } = credencialClienteGoogle();
  const redirectUri = `${origin.replace(/\/$/, "")}/configuracion`;

  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cid,
      client_secret: csec,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });

  if (!r.ok) {
    const b = await r.text();
    throw new Error(`Google rechazó la autorización: ${b}`);
  }

  const tokens = (await r.json()) as { access_token: string; refresh_token?: string };
  if (!tokens.refresh_token) {
    throw new Error("Google no devolvió un token permanente. Revoca el acceso en tu cuenta de Google e inténtalo de nuevo.");
  }

  const perfil = (await gmail("/users/me/profile", tokens.access_token)) as { emailAddress?: string };
  const email = (perfil.emailAddress ?? "").trim().toLowerCase();
  if (!email) {
    throw new Error("No se pudo obtener la dirección de correo de la cuenta de Google.");
  }

  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { error } = await db
    .from("configuracion_aplicacion")
    .upsert(
      {
        user_id: userId,
        gmail_email: email,
        gmail_refresh_token: tokens.refresh_token,
      } as never,
      { onConflict: "user_id" },
    );

  if (error) throw new Error(`No se pudo guardar la conexión de Gmail: ${error.message}`);
  return { email };
}

export async function desconectarCuentaGmail(userId: string): Promise<void> {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { error } = await db
    .from("configuracion_aplicacion")
    .update({ gmail_email: null, gmail_refresh_token: null } as never)
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
}

export async function obtenerEstadoGmail(userId: string): Promise<{ email: string }> {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { data } = await db
    .from("configuracion_aplicacion")
    .select("gmail_email")
    .eq("user_id", userId)
    .maybeSingle();
  const fila = data as { gmail_email?: string | null } | null;
  return { email: fila?.gmail_email ?? "" };
}

function decode(b64: string): string {
  if (!b64) return "";
  try {
    const clean = b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
    return Buffer.from(clean, "base64").toString("utf-8");
  } catch {
    try {
      const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
      return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
    } catch {
      return "";
    }
  }
}

function extraerTextos(p: Part | undefined, acum: { plains: string[]; htmls: string[] }) {
  if (!p) return;
  const mime = (p.mimeType ?? "").toLowerCase();
  const esAdjuntoConNombre = Boolean(p.filename && p.filename.trim().length > 0);

  if (!esAdjuntoConNombre && p.body?.data) {
    const decodificado = decode(p.body.data).trim();
    if (decodificado) {
      if (mime === "text/plain") {
        acum.plains.push(decodificado);
      } else if (mime === "text/html") {
        acum.htmls.push(decodificado);
      } else if (mime.startsWith("text/")) {
        acum.plains.push(decodificado);
      }
    }
  }

  for (const sub of p.parts ?? []) {
    extraerTextos(sub, acum);
  }
}

const sinHtml = (h: string) =>
  h
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/li>|<\/h[1-6]>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/ /gi, " ")
    .replace(/&/gi, "&")
    .replace(/</gi, "<")
    .replace(/>/gi, ">")
    .replace(/"/gi, '"')
    .replace(/'/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function obtenerCuerpoCompleto(payload: Part, snippet?: string): string {
  const acum = { plains: [] as string[], htmls: [] as string[] };
  extraerTextos(payload, acum);

  const textoPlano = acum.plains.join("\n\n").trim();
  const textoHtml = acum.htmls.map(sinHtml).join("\n\n").trim();

  if (textoPlano.length >= 20 && textoPlano.length >= textoHtml.length * 0.5) {
    return textoPlano;
  }
  if (textoHtml.length > 0) {
    return textoHtml;
  }
  if (textoPlano.length > 0) {
    return textoPlano;
  }
  return (snippet ?? "").trim();
}

async function obtenerAccessTokenUsuario(refreshTokenUsuario?: string | null): Promise<string> {
  const { cid, csec } = credencialClienteGoogle();
  const rtok = refreshTokenUsuario || process.env["GMAIL_REFRESH_TOKEN"];
  if (!rtok) {
    throw new Error("No tienes ninguna cuenta de Gmail vinculada. Conéctala primero desde Configuración.");
  }

  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cid,
      client_secret: csec,
      refresh_token: rtok,
      grant_type: "refresh_token",
    }),
  });
  if (!r.ok) {
    const b = await r.text();
    throw new Error(`La conexión con Gmail ha caducado o no es válida. Reconecta tu cuenta en Configuración. (${b})`);
  }
  const data = (await r.json()) as { access_token: string };
  return data.access_token;
}

async function gmail(path: string, token: string) {
  const r = await fetch(`${GATEWAY}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) {
    const b = await r.text();
    console.error(`Gmail [${r.status}]: ${b}`);
    throw new Error(`Gmail respondió ${r.status}: ${b}`);
  }
  return r.json();
}

async function asegurarBucket(db: SupabaseClient<Database>) {
  try {
    const { data: buckets } = await db.storage.listBuckets();
    const existe = (buckets ?? []).some((b) => b.id === DOCUMENTOS_BUCKET || b.name === DOCUMENTOS_BUCKET);
    if (!existe) {
      await db.storage.createBucket(DOCUMENTOS_BUCKET, { public: true });
    }
  } catch {
    await db.storage.createBucket(DOCUMENTOS_BUCKET, { public: true }).catch(() => {});
  }
}

/** Lee los correos reenviados de los últimos 30 días del usuario conectado y crea o repara sus trámites y adjuntos. */
export async function importarCorreos(_cliente?: SupabaseClient<Database>, userId?: string) {
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");

  await asegurarBucket(db);

  let consultaConfig = db
    .from("configuracion_aplicacion")
    .select("correo_referencia,user_id,gmail_refresh_token");

  if (userId) {
    consultaConfig = consultaConfig.eq("user_id", userId);
  } else {
    consultaConfig = consultaConfig.neq("correo_referencia", "").order("id").limit(1);
  }

  const { data: configRaw, error: configError } = await consultaConfig.maybeSingle();
  if (configError) throw configError;

  const config = configRaw as {
    correo_referencia?: string | null;
    user_id?: string | null;
    gmail_refresh_token?: string | null;
  } | null;

  const remitenteConfigurado = config?.correo_referencia || CORREO_INICIAL;
  const uidEfectivo = userId ?? config?.user_id ?? undefined;

  const accessToken = await obtenerAccessTokenUsuario(config?.gmail_refresh_token);
  const perfil = (await gmail(`/users/me/profile`, accessToken)) as { emailAddress?: string };
  const q = encodeURIComponent(busquedaCorreo(remitenteConfigurado, perfil.emailAddress));
  const list = (await gmail(`/users/me/messages?maxResults=50&q=${q}`, accessToken)) as { messages?: { id: string }[] };
  const ids = (list.messages ?? []).map((m) => m.id);
  if (!ids.length) return { creados: 0, adjuntos: 0, errores: [] as string[] };

  let consultaTramites = db
    .from("tramites")
    .select("id,correo_id,descripcion_entrada")
    .in("correo_id", ids);
  if (uidEfectivo) {
    consultaTramites = consultaTramites.eq("user_id", uidEfectivo);
  }

  const { data: ya, error: lecturaError } = await consultaTramites;
  if (lecturaError) throw lecturaError;
  const hechos = new Map((ya ?? []).map((r) => [r.correo_id, r]));

  let creados = 0, adjuntos = 0;
  const errores: string[] = [];

  for (const id of ids) {
    try {
      const m = (await gmail(`/users/me/messages/${id}?format=full`, accessToken)) as {
        snippet?: string;
        internalDate: string;
        payload: Part & { headers: { name: string; value: string }[] };
      };
      const h = (n: string) => m.payload.headers.find((x) => x.name.toLowerCase() === n)?.value ?? "";
      const from = h("from").match(/<([^>]+)>/)?.[1] ?? h("from").trim();
      const propia = perfil.emailAddress?.toLowerCase() === remitenteConfigurado.toLowerCase();
      if (!propia && from.toLowerCase() !== remitenteConfigurado.toLowerCase()) continue;
      if (!asuntoValido(h("subject"))) continue;

      const cuerpoExtraido = obtenerCuerpoCompleto(m.payload, m.snippet);
      const parseado = correoATramite({
        asunto: h("subject"),
        cuerpo: cuerpoExtraido,
        fecha: new Date(Number(m.internalDate)),
        remitente: h("from"),
      });

      const descripcionFinal =
        parseado.descripcion_entrada && parseado.descripcion_entrada.trim().length > 10
          ? parseado.descripcion_entrada.trim()
          : cuerpoExtraido;

      const existente = hechos.get(id);
      let tramiteId = existente?.id;

      if (!tramiteId) {
        const { data, error } = await db
          .from("tramites")
          .insert({
            ...parseado,
            descripcion_entrada: descripcionFinal,
            correo_id: id,
            ...(uidEfectivo ? { user_id: uidEfectivo } : {}),
          })
          .select("id")
          .single();
        if (error || !data) {
          errores.push(`No se pudo crear el trámite de «${h("subject")}»: ${error?.message ?? ""}`);
          continue;
        }
        tramiteId = data.id;
        creados++;
      } else {
        const descActual = (existente?.descripcion_entrada ?? "").trim();
        if (descActual.length < 15 && descripcionFinal.length > descActual.length) {
          await db
            .from("tramites")
            .update({
              descripcion_entrada: descripcionFinal,
              ...(parseado.numero_registro ? { numero_registro: parseado.numero_registro } : {}),
              ...(parseado.remitente ? { remitente: parseado.remitente } : {}),
            })
            .eq("id", tramiteId);
        }
      }

      const { data: existentes, error: docError } = await db
        .from("documentos_tramite")
        .select("correo_parte_id,nombre")
        .eq("tramite_id", tramiteId);
      if (docError) {
        errores.push(`No se pudieron comprobar los documentos de «${h("subject")}»`);
        continue;
      }
      const guardados = new Set((existentes ?? []).map((d) => d.correo_parte_id).filter(Boolean));
      const nombresGuardados = new Set((existentes ?? []).map((d) => d.nombre).filter(Boolean));

      for (const parte of adjuntosCorreo(m.payload)) {
        if (guardados.has(parte.clave) || nombresGuardados.has(parte.filename)) continue;
        try {
          const contenido =
            parte.body?.data ??
            ((await gmail(
              `/users/me/messages/${id}/attachments/${encodeURIComponent(parte.body?.attachmentId ?? "")}`,
              accessToken,
            )) as { data: string }).data;
          const bytes = decodificarAdjunto(contenido);
          const ruta = rutaDocumento(tramiteId, `correo-${id}-${parte.clave.replace(/[^\w.-]/g, "_")}`, parte.filename);
          const mime = parte.mimeType ?? "application/octet-stream";

          let { error: uploadError } = await db.storage
            .from(DOCUMENTOS_BUCKET)
            .upload(ruta, bytes, { contentType: mime, upsert: true });

          if (uploadError && /bucket not found/i.test(uploadError.message)) {
            await db.storage.createBucket(DOCUMENTOS_BUCKET, { public: true });
            const retry = await db.storage
              .from(DOCUMENTOS_BUCKET)
              .upload(ruta, bytes, { contentType: mime, upsert: true });
            uploadError = retry.error;
          }

          if (uploadError && !/already exists|duplicate/i.test(uploadError.message)) {
            throw uploadError;
          }

          const { error } = await db.from("documentos_tramite").insert({
            tramite_id: tramiteId,
            nombre: parte.filename,
            ruta,
            mime_type: mime,
            tamano: bytes.length,
            categoria: "Correo",
            correo_parte_id: parte.clave,
            ...(uidEfectivo ? { user_id: uidEfectivo } : {}),
          });
          if (error && !/duplicate|unique/i.test(error.message)) throw error;
          adjuntos++;
          guardados.add(parte.clave);
        } catch (e) {
          console.error("Adjunto no importado", parte.filename, e);
          errores.push(`No se pudo guardar «${parte.filename}»: ${e instanceof Error ? e.message : ""}`);
        }
      }
    } catch (e) {
      errores.push(`No se pudo leer el correo ${id}`);
      console.error("Error leyendo correo", id, e);
    }
  }
  return { creados, adjuntos, errores };
}
