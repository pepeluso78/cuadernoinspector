import { addDays, startOfWeek } from "date-fns";
import { FESTIVOS, toISODate } from "./plazos";

/** Devuelve true si `d` coincide con el día habitual de trabajo a distancia, no es festivo y no ha sido desactivado para esa fecha concreta. */
export function esTrabajoDistancia(
  d: Date,
  diaSemana: number | null | undefined,
  diasExcluidos?: readonly string[] | null,
): boolean {
  if (!diaSemana) return false;
  const iso = toISODate(d);
  if (FESTIVOS[iso]) return false;
  if (diasExcluidos?.includes(iso)) return false;
  return d.getDay() === diaSemana;
}

/** Devuelve true si `d` es un día habitual de trabajo a distancia que fue desactivado manualmente para esa fecha concreta. */
export function esTrabajoDistanciaDesactivado(
  d: Date,
  diaSemana: number | null | undefined,
  diasExcluidos?: readonly string[] | null,
): boolean {
  if (!diaSemana) return false;
  const iso = toISODate(d);
  if (FESTIVOS[iso]) return false;
  return d.getDay() === diaSemana && Boolean(diasExcluidos?.includes(iso));
}

export function esDiaGuardia(
  d: Date,
  diaGuardia: number | null | undefined,
  cambios: Record<string, string | null> = {},
): boolean {
  const iso = toISODate(d);
  if (FESTIVOS[iso]) return false;
  const lunes = toISODate(startOfWeek(d, { weekStartsOn: 1 }));
  if (lunes in cambios) {
    return cambios[lunes] === iso;
  }
  return Boolean(diaGuardia) && d.getDay() === diaGuardia;
}

export function fechasSemanaLaboral(lunes: Date): Date[] {
  return [0, 1, 2, 3, 4].map((i) => addDays(lunes, i));
}
