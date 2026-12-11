export function puedeUsarOutlookCompartido(correo: string | null | undefined): boolean {
  return Boolean((correo ?? "").trim());
}
