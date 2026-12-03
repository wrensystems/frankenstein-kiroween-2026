import { useId, useState, type FormEvent } from 'react';

/**
 * A form built from a capability's own argument schema, so any faculty can be
 * tried by hand without a language model. It handles what the registered
 * schemas use: text, numbers, choices, dates, times, lists of choices and nested
 * objects. Whatever it cannot show keeps the schema's default. The server still
 * validates everything; a refusal comes back as a plain message.
 */

export interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  enum?: unknown[];
  default?: unknown;
  description?: string;
  pattern?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  items?: Schema;
}

export interface FormContext {
  /** The habitat's IANA zone, offered for any field described as a time zone. */
  zone: string;
  /** The habitat's city, offered for any place field (latitude and longitude). */
  place?: { name: string; latitudeDeg: number; longitudeDeg: number };
  /** Local calendar date and clock time, for date and time fields. */
  today: string;
  now: string;
}

type Values = { [key: string]: unknown };

const DATE = '^\\d{4}-\\d{2}-\\d{2}$';
const isDate = (s: Schema) => s.pattern === DATE;
const isTime = (s: Schema) => !!s.pattern && /\[01\]\\d\|2\[0-3\]/.test(s.pattern);
const typeOf = (s: Schema) => (Array.isArray(s.type) ? s.type[0] : s.type);
const label = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/ Deg$/, ' (degrees)')
    .replace(/ M$/, ' (metres)');

/** Can this schema be filled in by the form? Otherwise the faculty is for a model or a person with an ID to call. */
export function formable(schema: Schema): boolean {
  const props = schema.properties ?? {};
  const needed = schema.required ?? [];
  return needed.every((k) => {
    const p = props[k];
    return !!p && supported(p);
  });
}

function supported(s: Schema): boolean {
  const t = typeOf(s);
  if (s.format === 'uuid' || (s.pattern && !isDate(s) && !isTime(s))) return false;
  if (t === 'object') return Object.values(s.properties ?? {}).length > 0 && (s.required ?? []).every((k) => !!s.properties?.[k] && supported(s.properties[k]!));
  if (t === 'array') return !!s.items?.enum;
  return t === 'string' || t === 'number' || t === 'integer' || t === 'boolean';
}

function initial(s: Schema, ctx: FormContext, own: boolean): unknown {
  const t = typeOf(s);
  if (t === 'object') {
    const out: Values = {};
    for (const [k, p] of Object.entries(s.properties ?? {})) if (supported(p)) out[k] = initial(p, ctx, (s.required ?? []).includes(k));
    // A place (latitude and longitude) starts on the habitat's own city.
    if (ctx.place && s.properties?.latitudeDeg && s.properties.longitudeDeg) {
      out.latitudeDeg = ctx.place.latitudeDeg;
      out.longitudeDeg = ctx.place.longitudeDeg;
      if (s.properties.name) out.name = ctx.place.name;
    }
    return out;
  }
  if (s.default !== undefined) return s.default;
  if (isDate(s) && own) return ctx.today;
  if (isTime(s) && own) return ctx.now;
  if (t === 'string' && /IANA time zone/i.test(s.description ?? '')) return ctx.zone;
  if (t === 'array') return [];
  if (t === 'boolean') return false;
  return '';
}

/** Turn what the person typed into the argument object, dropping empty optional fields. */
export function collect(s: Schema, v: unknown): unknown {
  const t = typeOf(s);
  if (t === 'object') {
    const out: Values = {};
    for (const [k, p] of Object.entries(s.properties ?? {})) {
      if (!supported(p)) continue;
      const got = collect(p, (v as Values | undefined)?.[k]);
      if (got !== undefined) out[k] = got;
    }
    return out;
  }
  if (t === 'number' || t === 'integer') return v === '' || v === undefined ? undefined : Number(v);
  if (t === 'array') return Array.isArray(v) && v.length ? v : undefined;
  if (t === 'string') return v === '' || v === undefined ? undefined : v;
  return v;
}

function Field({
  name,
  schema,
  required,
  value,
  onChange,
  parent,
}: {
  name: string;
  schema: Schema;
  required: boolean;
  value: unknown;
  onChange(next: unknown): void;
  parent: string;
}) {
  const id = `${parent}-${name}`;
  const t = typeOf(schema);
  const minNote = schema.minLength && schema.minLength > 1 ? `At least ${schema.minLength} characters.` : '';
  const hint = schema.description || minNote ? <span className="argsform__hint">{[schema.description, minNote].filter(Boolean).join(' ')}</span> : null;
  const text = label(name) + (required ? '' : ' (optional)');

  if (t === 'object') {
    const v = (value ?? {}) as Values;
    return (
      <fieldset className="argsform__group">
        <legend>{text}</legend>
        {hint}
        {Object.entries(schema.properties ?? {})
          .filter(([, p]) => supported(p))
          .map(([k, p]) => (
            <Field key={k} name={k} schema={p} required={(schema.required ?? []).includes(k)} value={v[k]} parent={id} onChange={(next) => onChange({ ...v, [k]: next })} />
          ))}
      </fieldset>
    );
  }

  if (t === 'array' && schema.items?.enum) {
    const chosen = (value as string[] | undefined) ?? [];
    return (
      <fieldset className="argsform__group">
        <legend>{text}</legend>
        {hint}
        <div className="argsform__choices">
          {schema.items.enum.map((opt) => {
            const o = String(opt);
            return (
              <label key={o} className="argsform__choice">
                <input type="checkbox" checked={chosen.includes(o)} onChange={(e) => onChange(e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))} /> {o}
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  }

  if (t === 'boolean') {
    return (
      <label className="argsform__choice">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> {text}
      </label>
    );
  }

  return (
    <div className="argsform__field">
      <label htmlFor={id}>{text}</label>
      {hint}
      {schema.enum ? (
        <select id={id} className="field" value={String(value ?? '')} required={required} onChange={(e) => onChange(e.target.value)}>
          {!required ? <option value="">(none)</option> : null}
          {schema.enum.map((o) => (
            <option key={String(o)} value={String(o)}>
              {String(o)}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className="field"
          type={isDate(schema) ? 'date' : isTime(schema) ? 'time' : t === 'number' || t === 'integer' ? 'number' : 'text'}
          step={t === 'integer' ? 1 : t === 'number' ? 'any' : undefined}
          min={schema.minimum}
          max={schema.maximum}
          minLength={schema.minLength}
          maxLength={schema.maxLength}
          required={required}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

export function ArgsForm({
  schema,
  ctx,
  submitLabel,
  busy,
  onSubmit,
}: {
  schema: Schema;
  ctx: FormContext;
  submitLabel: string;
  busy: boolean;
  onSubmit(args: unknown): void;
}) {
  const id = useId();
  const [values, setValues] = useState<Values>(() => initial(schema, ctx, true) as Values);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit(collect(schema, values));
  }

  return (
    <form className="argsform" onSubmit={submit}>
      {Object.entries(schema.properties ?? {})
        .filter(([, p]) => supported(p))
        .map(([k, p]) => (
          <Field key={k} name={k} schema={p} required={(schema.required ?? []).includes(k)} value={values[k]} parent={id} onChange={(next) => setValues((v) => ({ ...v, [k]: next }))} />
        ))}
      <button type="submit" className="btn" disabled={busy}>
        {submitLabel}
      </button>
    </form>
  );
}
