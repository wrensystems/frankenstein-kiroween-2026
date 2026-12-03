/**
 * Adapter allowlist check. An adapter states the slice of an upstream tool's input
 * schema it relies on. A listed schema is compatible when everything the adapter
 * sends still exists with the same type, and the upstream asks for nothing the
 * adapter does not always send. Anything else disables that one operation.
 */
export interface SchemaExpectation {
  type?: string;
  /** Values the adapter may send. The listed enum must still contain all of them. */
  enum?: string[];
  /** Properties the adapter may send. */
  properties?: Record<string, SchemaExpectation>;
  /** Properties the adapter always sends. The listed `required` must be a subset. */
  always?: string[];
  items?: SchemaExpectation;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function typesOf(schema: Json): string[] {
  const t = schema.type;
  return Array.isArray(t) ? t.map(String) : typeof t === 'string' ? [t] : [];
}

/** Problems found, empty when the listed schema still fits the adapter. */
export function compareSchema(expected: SchemaExpectation, listed: unknown, path = 'input'): string[] {
  if (!isObj(listed)) return [`${path}: schema is missing`];
  const problems: string[] = [];

  if (expected.type) {
    const types = typesOf(listed);
    if (types.length > 0 && !types.includes(expected.type)) {
      problems.push(`${path}: type is ${types.join('|')}, adapter sends ${expected.type}`);
    }
  }
  if (expected.enum && Array.isArray(listed.enum)) {
    const missing = expected.enum.filter((v) => !(listed.enum as unknown[]).includes(v));
    if (missing.length > 0) problems.push(`${path}: enum no longer allows ${missing.join(', ')}`);
  }
  if (expected.properties) {
    const props = isObj(listed.properties) ? listed.properties : {};
    for (const [name, sub] of Object.entries(expected.properties)) {
      if (!(name in props)) problems.push(`${path}.${name}: property was removed`);
      else problems.push(...compareSchema(sub, props[name], `${path}.${name}`));
    }
  }
  if (expected.always || expected.properties) {
    const always = new Set(expected.always ?? []);
    const required = Array.isArray(listed.required) ? (listed.required as unknown[]).map(String) : [];
    for (const name of required) {
      if (!always.has(name)) problems.push(`${path}.${name}: now required, adapter does not always send it`);
    }
  }
  if (expected.items) {
    problems.push(...compareSchema(expected.items, listed.items, `${path}[]`));
  }
  return problems;
}
