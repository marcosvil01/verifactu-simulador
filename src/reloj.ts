/**
 * Reloj del simulador: real, desplazado (`desfaseMs`, sigue corriendo) o congelado (`fijo`).
 * Lo usa todo lo que depende de la hora.
 */
export class Reloj {
  fijo?: number;
  desfaseMs = 0;

  ahora(): Date {
    return new Date(this.fijo ?? Date.now() + this.desfaseMs);
  }

  estado(): { ahora: string; modo: 'real' | 'fijo' | 'desplazado'; desfaseMs: number } {
    return { ahora: this.ahora().toISOString(), modo: this.fijo !== undefined ? 'fijo' : this.desfaseMs ? 'desplazado' : 'real', desfaseMs: this.desfaseMs };
  }

  /**
   * {"now": ISO-8601} pone esa hora y el reloj sigue corriendo (con "fijo": true se congela); {"offsetMs": n} lo desplaza.
   * Devuelve un mensaje de error o undefined.
   */
  configurar(v: unknown): string | undefined {
    const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
    if (o.fijo !== undefined && typeof o.fijo !== 'boolean') return 'fijo debe ser true o false';
    if (typeof o.now === 'string' && o.offsetMs === undefined) {
      const t = Date.parse(o.now);
      if (!/^\d{4}-\d{2}-\d{2}T/.test(o.now) || Number.isNaN(t)) return 'now debe ser una fecha ISO-8601 (2026-12-01T10:00:00+01:00)';
      this.fijo = o.fijo ? t : undefined;
      this.desfaseMs = o.fijo ? 0 : t - Date.now();
      return undefined;
    }
    if (Number.isInteger(o.offsetMs) && Math.abs(o.offsetMs as number) <= 10 * 366 * 86_400_000 && o.now === undefined && !o.fijo) {
      this.fijo = undefined;
      this.desfaseMs = o.offsetMs as number;
      return undefined;
    }
    return 'Envía {"now": "ISO-8601"} (opcional "fijo": true) o {"offsetMs": entero} (como mucho 10 años)';
  }

  real(): void {
    this.fijo = undefined;
    this.desfaseMs = 0;
  }
}
