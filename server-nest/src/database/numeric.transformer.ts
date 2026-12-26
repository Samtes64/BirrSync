import type { ValueTransformer } from 'typeorm';

/** Postgres NUMERIC arrives as a string (to keep precision); amounts here fit safely in a JS number. */
export const numeric: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};
