import { ValueTransformer } from 'typeorm';

/** NUMERIC/DECIMAL (returned by pg as string) -> number. For rates/ratings only, NOT money. */
export const numericTransformer: ValueTransformer = {
  to: (v?: number | null) => v,
  from: (v?: string | null) => (v == null ? null : parseFloat(v)),
};

/**
 * BIGINT (returned by pg as string) -> number. Money is stored in minor units
 * (piastres), so Number.MAX_SAFE_INTEGER (~9e15) is far beyond any realistic amount.
 */
export const bigintTransformer: ValueTransformer = {
  to: (v?: number | null) => v,
  from: (v?: string | null) => (v == null ? null : Number(v)),
};
