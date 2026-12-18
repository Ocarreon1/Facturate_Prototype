/** Almacenamiento del motor v2 en D1, con control de versión optimista en cada cambio de un trabajo. */
import { JobError, type Job, type JobState } from "../jobs";

type Row = Record<string, unknown>;

export class D1Store {
  constructor(private db: D1Database) {}

  async createJob(job: Job) {
    await this.db.prepare("INSERT INTO engine_jobs (id,user_id,state,version,data,created_at,updated_at) VALUES (?,?,?,?,?,?,?)")
      .bind(job.id, job.userId, job.state, job.version, JSON.stringify(job), job.createdAt, job.updatedAt).run();
  }

  async getJob(id: string, userId?: string): Promise<Job | null> {
    const row = userId
      ? await this.db.prepare("SELECT data FROM engine_jobs WHERE id=? AND user_id=?").bind(id, userId).first<Row>()
      : await this.db.prepare("SELECT data FROM engine_jobs WHERE id=?").bind(id).first<Row>();
    return row ? JSON.parse(String(row.data)) as Job : null;
  }

  /** Guarda `next` solo si en la base sigue la versión `from`. Si otro proceso ya lo cambió, falla. */
  async saveJob(next: Job, from: number) {
    const result = await this.db.prepare("UPDATE engine_jobs SET state=?,version=?,data=?,updated_at=? WHERE id=? AND version=?")
      .bind(next.state, next.version, JSON.stringify(next), next.updatedAt, next.id, from).run();
    if (!result.meta.changes) throw new JobError("CONFLICT", "El trabajo cambió mientras se procesaba. No se repite ninguna acción.");
    return next;
  }

  async jobsInStates(states: JobState[], updatedBefore: string, limit = 25): Promise<Job[]> {
    const marks = states.map(() => "?").join(",");
    const { results } = await this.db.prepare(`SELECT data FROM engine_jobs WHERE state IN (${marks}) AND updated_at < ? ORDER BY updated_at LIMIT ?`).bind(...states, updatedBefore, limit).all<Row>();
    return results.map(row => JSON.parse(String(row.data)) as Job);
  }

  async jobsForUser(userId: string, states: JobState[]): Promise<Job[]> {
    const marks = states.map(() => "?").join(",");
    const { results } = await this.db.prepare(`SELECT data FROM engine_jobs WHERE user_id=? AND state IN (${marks}) ORDER BY created_at DESC LIMIT 200`).bind(userId, ...states).all<Row>();
    return results.map(row => JSON.parse(String(row.data)) as Job);
  }

  async event(userId: string, jobId: string | null, kind: string, detail: unknown) {
    await this.db.prepare("INSERT INTO engine_events (id,job_id,user_id,at,kind,detail) VALUES (?,?,?,?,?,?)")
      .bind(crypto.randomUUID(), jobId, userId, new Date().toISOString(), kind, JSON.stringify(detail)).run();
  }

  async events(userId: string, jobId: string) {
    const { results } = await this.db.prepare("SELECT at,kind,detail FROM engine_events WHERE user_id=? AND job_id=? ORDER BY at").bind(userId, jobId).all<Row>();
    return results.map(row => ({ at: String(row.at), kind: String(row.kind), detail: JSON.parse(String(row.detail)) }));
  }

  async getProfile(userId: string) {
    const row = await this.db.prepare("SELECT data,inbound_alias,standing_authorization FROM engine_profiles WHERE user_id=?").bind(userId).first<Row>();
    return row ? { data: JSON.parse(String(row.data)) as Record<string, string>, alias: String(row.inbound_alias), standing: Number(row.standing_authorization) === 1 } : null;
  }

  async userByAlias(alias: string) {
    const row = await this.db.prepare("SELECT user_id FROM engine_profiles WHERE inbound_alias=?").bind(alias.toLowerCase()).first<Row>();
    return row ? String(row.user_id) : null;
  }

  async putProfile(userId: string, data: Record<string, string>, alias: string, standing: boolean) {
    await this.db.prepare("INSERT INTO engine_profiles (user_id,data,inbound_alias,standing_authorization,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data,standing_authorization=excluded.standing_authorization,updated_at=excluded.updated_at")
      .bind(userId, JSON.stringify(data), alias, standing ? 1 : 0, new Date().toISOString()).run();
  }

  async putFile(file: { id: string; userId: string; objectKey: string; mime: string; sha256: string; kind: string }) {
    const existing = await this.db.prepare("SELECT id FROM engine_files WHERE user_id=? AND kind=? AND sha256=?").bind(file.userId, file.kind, file.sha256).first<Row>();
    if (existing) return { id: String(existing.id), duplicate: true };
    await this.db.prepare("INSERT INTO engine_files (id,user_id,object_key,mime,sha256,kind,created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(file.id, file.userId, file.objectKey, file.mime, file.sha256, file.kind, new Date().toISOString()).run();
    return { id: file.id, duplicate: false };
  }

  async getFile(id: string, userId: string) {
    const row = await this.db.prepare("SELECT object_key,mime FROM engine_files WHERE id=? AND user_id=?").bind(id, userId).first<Row>();
    return row ? { objectKey: String(row.object_key), mime: String(row.mime) } : null;
  }
}
