// Factúrate · App 4 · memoria por comercio.
// Guarda cómo se factura en cada portal, qué pasó en cada intento y qué tickets ya se solicitaron.
// Nunca guarda datos del cliente ni del ticket: los pasos dicen QUÉ dato va en cada campo, no su valor.
// Con DATABASE_URL usa Postgres (permanente). Sin ella usa un archivo, que en Render se borra al reiniciar.
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { SEEDS } from "./portal-seeds.mjs";

const now = () => new Date().toISOString();
const MAX_ATTEMPTS = 200;

/** Dirección sin protocolo, www, sesión, consulta ni diagonal final: sirve para reconocer el portal. */
export function aliasOf(url) {
  try { const u = new URL(url); return (u.host.replace(/^www\./, "") + u.pathname.replace(/;jsessionid=[^/]*/i, "").replace(/\/+$/, "")).toLowerCase() + (u.hash.length > 2 ? u.hash.toLowerCase() : ""); } catch { return ""; }
}
const hostOf = (alias) => alias.split(/[/#]/)[0].replace(/:\d+$/, "");

/** Un renglón JSON por cambio; al leer gana el último. */
export function fileBackend(path) {
  return { permanent: false,
    async all() { const m = new Map(); let text = ""; try { text = await readFile(path, "utf8"); } catch { return []; }
      for (const l of text.split("\n")) if (l) try { const r = JSON.parse(l); m.set(r.kind + "|" + r.id, r); } catch { /* renglón cortado */ }
      return [...m.values()]; },
    async put(kind, id, data) { await mkdir(dirname(path), { recursive: true }); await appendFile(path, JSON.stringify({ kind, id, data }) + "\n"); } };
}
/** `from`: tabla de la App 3, que se lee pero nunca se cambia. De ahí salen los caminos ya aprendidos y los tickets ya solicitados; el historial es de cada app. */
export function postgresBackend(pool, { table = "facturate_memoria_app4", from = "facturate_memoria" } = {}) {
  let ready; const init = () => ready ||= pool.query("create table if not exists " + table + " (kind text not null, id text not null, data jsonb not null, updated_at timestamptz not null default now(), primary key (kind, id))").catch(e => { ready = null; throw e; });
  const shared = async () => Boolean((await pool.query("select to_regclass($1) as t", [from])).rows[0]?.t);
  return { permanent: true,
    // Al leer gana el último: lo propio va después de lo heredado.
    async all() {
      await init(); const old = await shared() ? (await pool.query("select kind, id, data from " + from + " where kind in ('portal', 'envio') order by updated_at")).rows : [];
      return [...old.map(r => r.kind === "portal" ? { ...r, data: { ...r.data, origin: "App 3" } } : r), ...(await pool.query("select kind, id, data from " + table + " order by updated_at")).rows];
    },
    async lockedElsewhere(key) { return await shared() && (await pool.query("select data from " + from + " where kind = 'envio' and id = $1", [key])).rows.some(r => !r.data?.released); },
    async put(kind, id, data) { await init(); await pool.query("insert into " + table + " (kind, id, data) values ($1, $2, $3) on conflict (kind, id) do update set data = excluded.data, updated_at = now()", [kind, id, JSON.stringify(data)]); } };
}
export async function openMemory({ env = {}, file }) {
  if (!env.DATABASE_URL) return new Memory(file ? fileBackend(file) : null);
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 3, connectionTimeoutMillis: 15_000, query_timeout: 15_000 });
  pool.on("error", () => console.error("Memoria: se perdió una conexión con la base de datos."));
  return new Memory(postgresBackend(pool));
}

export class Memory {
  constructor(backend = null, seeds = SEEDS) { this.backend = backend; this.seeds = seeds; this.portals = new Map(); this.locks = new Set(); this.attempts = new Map(); }
  get permanent() { return Boolean(this.backend?.permanent); }
  /** Se carga una vez; si falla, la próxima llamada lo vuelve a intentar. */
  load() {
    return this._loading ||= (async () => {
      for (const r of await this.backend?.all() || []) {
        if (r.kind === "portal") this.portals.set(r.id, r.data); else if (r.kind === "envio") { r.data?.released ? this.locks.delete(r.id) : this.locks.add(r.id); } else if (r.kind === "intento") this.attempts.set(r.id, r.data);
      }
      for (const s of this.seeds) if (!this.portals.has(s.id)) this.portals.set(s.id, blank(s));
    })().catch(e => { this._loading = null; throw e; });
  }
  /** Se guarda ANTES de solicitar. Si no se puede guardar, lanza el error y no se solicita nada. */
  async lock(key) { this.locks.add(key); await this.backend?.put("envio", key, { at: now() }); }

  /** ¿La otra app ya solicitó este ticket? Se pregunta en el momento, no al arrancar. */
  async lockedElsewhere(key) { return Boolean(await this.backend?.lockedElsewhere?.(key)); }

  /** Solo cuando es seguro que no se pulsó el botón final. Si no se puede guardar, el ticket sigue apartado. */
  async release(key) { await this.backend?.put("envio", key, { at: now(), released: true }); this.locks.delete(key); }

  /** `exact`: es la misma dirección del ticket. Si no, es otro portal del mismo sitio y solo sirve como orientación. */
  find(url) {
    const a = aliasOf(url); if (!a) return null;
    const all = [...this.portals.values()], exact = all.find(p => p.id === a || p.aliases.includes(a));
    if (exact) return { portal: exact, exact: true };
    const near = all.filter(p => p.steps.length && [p.id, ...p.aliases].some(x => hostOf(x) === hostOf(a))).sort((x, y) => y.ok - x.ok)[0];
    return near ? { portal: near, exact: false } : null;
  }
  async _save(p) { p.updatedAt = now(); this.portals.set(p.id, p); await this.backend?.put("portal", p.id, p); return p; }
  async _update(url, name, change) {
    const hit = this.find(url), id = aliasOf(url); if (!id) return null;
    const p = hit?.exact ? structuredClone(hit.portal) : blank({ id, name, aliases: [id] });
    change(p); return this._save(p);
  }
  /** Un recorrido nuevo. Queda «en prueba» hasta que un portal confirme una factura hecha con él. */
  learnRoute(url, name, { steps, notes, finalButton, captcha, entryUrl }) {
    return this._update(url, name, p => { Object.assign(p, { steps: steps.slice(0, 60), finalButton: finalButton || p.finalButton, status: "en_prueba", foundUrl: entryUrl || null, version: (p.version || 0) + 1, streak: 0 }); if (notes) p.notes = notes.slice(0, 2000); if (captcha) p.captcha = true; });
  }
  learnConnection(url, name, connection) { return this._update(url, name, p => { p.connection = connection; }); }
  /** El portal confirmó la factura: el camino y la liga pasan a ser de confianza. */
  succeed(url, name, { entryUrl: known, finalButton, review = false } = {}) {
    return this._update(url, name, p => { const entryUrl = known || p.foundUrl; p.ok++; p.streak = 0; if (p.steps.length) p.status = review ? "revisar" : "confiable"; if (entryUrl && aliasOf(entryUrl) !== aliasOf(url)) p.entryUrl = entryUrl; if (finalButton) p.finalButton = finalButton; if (!review) p.lessons = []; });
  }
  /** Una falla del recorrido (no un rechazo del ticket). Con dos seguidas, el explorador lo vuelve a recorrer. */
  fail(url, name, lesson) {
    return this._update(url, name, p => { p.fail++; p.streak = (p.streak || 0) + 1; p.lessons = [...p.lessons, { at: now(), text: String(lesson).slice(0, 300) }].slice(-6); if (p.steps.length && p.streak >= 2) p.status = "revisar"; });
  }
  async record(attempt) {
    this.attempts.set(attempt.id, attempt); while (this.attempts.size > MAX_ATTEMPTS) this.attempts.delete(this.attempts.keys().next().value);
    await this.backend?.put("intento", attempt.id, attempt);
  }
  view() {
    return { permanent: this.permanent,
      portals: [...this.portals.values()].sort((a, b) => String(b.updatedAt || "").localeCompare(a.updatedAt || "")).map(({ id, name, status, ok, fail, origin, connection, captcha, steps, notes, finalButton, lessons, updatedAt }) => ({ id, name, status, ok, fail, origin: origin || null, connection, captcha, steps: steps.map(stepText), notes, finalButton, lessons, updatedAt })),
      attempts: [...this.attempts.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50) };
  }
}
const blank = ({ id, name = "", aliases = [], entryUrl = null, connection = null, captcha = false, notes = "" }) => ({ id, name, aliases, entryUrl, connection, captcha, notes, steps: [], finalButton: "", lessons: [], ok: 0, fail: 0, streak: 0, version: 0, status: "pista", updatedAt: null });

export const stepText = (s) => s.accion === "escribir" ? `En «${s.campo}» va ${s.dato}${s.formato ? ` (${s.formato})` : ""}`
  : s.accion === "elegir" ? `En «${s.campo}» elegir «${s.opcion}»` : s.accion === "ir" ? `Abrir ${s.url}` : s.accion === "captcha" ? "Resolver el CAPTCHA" : `Pulsar «${s.texto}»`;

/** Lo aprendido, como guía para el agente que llena. */
export function routeText(hit) {
  if (!hit) return "";
  const { portal: p, exact } = hit, out = [];
  if (!exact) out.push("Esto es de OTRO comercio que usa el mismo sistema. Sirve de orientación; los campos pueden cambiar.");
  if (p.notes) out.push(p.notes);
  if (p.steps.length) out.push(p.status === "confiable" ? `Camino que ya produjo ${p.ok} factura(s):` : "Camino recorrido antes, todavía sin confirmar:", ...p.steps.map((s, i) => `${i + 1}. ${stepText(s)}`)); if (p.steps.length && p.entryUrl) out.push("Si ya estás en el formulario, omite los pasos para llegar a él.");
  if (p.finalButton) out.push(p.ok || !p.streak ? `Botón final, que NO debes pulsar: «${p.finalButton}».` : `En el intento anterior se tomó «${p.finalButton}» como botón final, sin confirmarlo.`);
  if (p.lessons.length) out.push("Fallas recientes que hay que evitar:", ...p.lessons.slice(-3).map(l => "- " + l.text));
  if (out.length) out.push("Es una guía: si la página es distinta, guíate por lo que ves. Las REGLAS mandan sobre esta guía.");
  return out.join("\n");
}
