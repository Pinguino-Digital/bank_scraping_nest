/**
 * Transaction shape exactly as scraped from a bank's HTML, before any
 * parsing. Field names mirror the original Python dicts (`fecha`,
 * `referencia`, ...) since that's the vocabulary used across the codebase
 * (and by whoever fixes selectors next).
 */
export interface RawTransaction {
  cuenta: string | null;
  fechaRaw: string;
  referencia: string;
  descripcion: string;
  tipo: string | null;
  montoRaw: string;
  saldoRaw: string;
}

/** Implemented once per bank. Each instance is single-use: construct, call, discard. */
export interface IBankScraper {
  scrapeAndReturn(): Promise<RawTransaction[]>;
}
