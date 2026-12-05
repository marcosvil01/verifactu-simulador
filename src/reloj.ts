/** Reloj del simulador: real, fijo (`fijo`) o desplazado (`desfaseMs`). Lo usa todo lo que depende de la hora. */
export class Reloj {
  fijo?: number;
  desfaseMs = 0;

  ahora(): Date {
    return new Date(this.fijo ?? Date.now() + this.desfaseMs);
  }

  estado(): { ahora: string; modo: 'real' | 'fijo' | 'desplazado'; desfaseMs: number } {
    return { ahora: this.ahora().toISOString(), modo: this.fijo !== undefined ? 'fijo' : this.desfaseMs ? 'desplazado' : 'real', desfaseMs: this.desfaseMs };
  }

  /** Aplica {"now": ISO-8601} o {"offsetMs": n}; devuelve un mensaje de error o undefined. */
  configurar(v: unknown): string | undefined {
    const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
    if (typeof o.now === 'string' && o.offsetMs === undefined) {
      const t = Date.parse(o.now);
      if (!/^\d{4}-\d{2}-\d{2}T/.test(o.now) || Number.isNaN(t)) return 'now debe ser una fecha ISO-8601 (2026-12-01T10:00:00+01:00)';
      this.fijo = t;
      this.desfaseMs = 0;
      return undefined;
    }
    if (Number.isInteger(o.offsetMs) && Math.abs(o.offsetMs as number) <= 10 * 366 * 86_400_000 && o.now === undefined) {
      this.fijo = undefined;
      this.desfaseMs = o.offsetMs as number;
      return undefined;
    }
    return 'Envía {"now": "ISO-8601"} o {"offsetMs": entero} (como mucho 10 años)';
  }

  real(): void {
    this.fijo = undefined;
    this.desfaseMs = 0;
  }
}
