import { ValueTransformer } from 'typeorm';

/**
 * node-postgres returns DECIMAL/NUMERIC columns as strings to avoid precision
 * loss, while our entities declare them as `number`. This transformer makes
 * the runtime value match the declared type.
 */
export class NumericTransformer implements ValueTransformer {
  to(value?: number | null): number | null | undefined {
    return value;
  }

  from(value?: string | number | null): number | null {
    if (value === null || value === undefined) return null;
    return Number(value);
  }
}
