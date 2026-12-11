/**
 * Fail-closed strict coercion helpers for clinical domain and wire contracts.
 * Prevents JavaScript's permissive coercion traps (`Number(true) === 1`,
 * `Number("") === 0`, `Number([]) === 0`, `Boolean("false") === true`,
 * `String({}) === "[object Object]"`).
 *
 * Pure ESM, zero DOM/Chrome dependencies, zero explicit `any`.
 */

const STRICT_NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Returns true only for non-null plain-like object records (rejects `null`,
 * primitives, arrays, `Date`, and `RegExp`).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isPlainRecord(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp)
  );
}

/**
 * Returns `value` as a plain record or `{}` when it is not a plain object.
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
export function asRecord(value) {
  return isPlainRecord(value) ? value : {};
}

/**
 * Returns `value` as a plain record or `null` when it is not a plain object.
 * @param {unknown} value
 * @returns {Record<string, unknown> | null}
 */
export function asRecordOrNull(value) {
  return isPlainRecord(value) ? value : null;
}

/**
 * Parses a strictly finite number from a `number` or trimmed numeric `string`.
 * Rejects booleans, empty/whitespace strings, arrays, objects, `NaN`, `Infinity`,
 * and strings with trailing non-numeric characters (e.g. `"12px"`).
 * @param {unknown} value
 * @returns {number | null}
 */
export function toFiniteNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || !STRICT_NUMERIC_RE.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Parses a strictly positive safe integer (`>= 1`).
 * Ideal for Rayen entity identifiers (`Id`, `IdAtencion`, `IdCita`, `fnpId`).
 * Rejects `0`, negative numbers, floats, booleans (`true`), arrays, and blank strings.
 * @param {unknown} value
 * @returns {number | null}
 */
export function toPositiveInt(value) {
  const n = toFiniteNumber(value);
  return n !== null && Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Parses a non-negative safe integer (`>= 0`).
 * Preserves explicit `0` / `"0"` while rejecting booleans (`false`), blank strings,
 * arrays (`[]`), negative numbers, and floats.
 * @param {unknown} value
 * @returns {number | null}
 */
export function toNonNegativeInt(value) {
  const n = toFiniteNumber(value);
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * Returns a trimmed non-empty string ONLY when `value` is a genuine `string`.
 * Rejects numbers, booleans, arrays, and objects (so `{}` never becomes `"[object Object]"`).
 * @param {unknown} value
 * @returns {string | null}
 */
export function toNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parses a boolean strictly (fail-closed):
 *  - Real booleans (`true` / `false`)
 *  - Exact numeric flags (`1` → `true`, `0` → `false`)
 *  - Canonical strings (`"true"`, `"1"`, `"si"`, `"sí"`, `"yes"` → `true`;
 *    `"false"`, `"0"`, `"no"` → `false`, case-insensitive trimmed)
 * Returns `null` for ambiguous strings (`""`, `"media"`, `"unknown"`), other numbers,
 * arrays, or objects.
 * @param {unknown} value
 * @returns {boolean | null}
 */
export function toStrictBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (
      normalized === "true" ||
      normalized === "1" ||
      normalized === "si" ||
      normalized === "sí" ||
      normalized === "yes"
    ) {
      return true;
    }
    if (normalized === "false" || normalized === "0" || normalized === "no") {
      return false;
    }
  }
  return null;
}

/**
 * Looks up the first own defined (`!== undefined`) key from an ordered alias list
 * (e.g. `["Id", "id"]`) on a plain record, distinguishing explicit `null`/`0`/`false`
 * from omitted fields.
 * @param {unknown} record
 * @param {readonly string[]} keys
 * @returns {{ found: boolean, value: unknown }}
 */
export function pickRecordField(record, keys) {
  if (!isPlainRecord(record)) return { found: false, value: undefined };
  for (const key of keys) {
    if (Object.hasOwn(record, key) && record[key] !== undefined) {
      return { found: true, value: record[key] };
    }
  }
  return { found: false, value: undefined };
}
