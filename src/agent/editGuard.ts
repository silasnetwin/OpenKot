/**
 * Bremse gegen editFile-Endlosschleifen lokaler Modelle: zählt Fehlversuche je
 * Datei innerhalb eines Turns. Nach dem zweiten Fehlversuch bekommt das Modell
 * einen klaren Stopp-Hinweis, der dritte Aufruf wird gar nicht mehr ausgeführt.
 */

export const EDIT_FILE_STOP_HINT =
  "STOPP: editFile ist für diese Datei bereits zweimal fehlgeschlagen. Rufe editFile für diese Datei nicht erneut auf, sondern schreibe die komplette Datei gezielt mit writeFile neu.";

export interface EditFileGuard {
  /**
   * Vor der Ausführung prüfen: blocked = dieser Aufruf darf nicht mehr laufen;
   * hint = Stopp-Hinweis, der ab dem zweiten Fehlversuch mitgegeben wird.
   */
  check(path: string): { blocked: boolean; hint: string | null };
  /** Fehlversuch zählen; liefert ab dem zweiten Versuch den Stopp-Hinweis. */
  fail(path: string): { count: number; hint: string | null };
  /** Erfolgreicher Schreibvorgang hebt die Bremse für die Datei auf. */
  succeed(path: string): void;
  /** Pro Turn zurücksetzen. */
  reset(): void;
}

export function createEditFileGuard(): EditFileGuard {
  const failures = new Map<string, number>();
  return {
    check(path) {
      // Ab zwei Fehlversuchen ist der nächste Aufruf der dritte – sperren.
      if ((failures.get(path) ?? 0) >= 2) return { blocked: true, hint: EDIT_FILE_STOP_HINT };
      return { blocked: false, hint: null };
    },
    fail(path) {
      const count = (failures.get(path) ?? 0) + 1;
      failures.set(path, count);
      return { count, hint: count >= 2 ? EDIT_FILE_STOP_HINT : null };
    },
    succeed(path) {
      failures.delete(path);
    },
    reset() {
      failures.clear();
    },
  };
}
