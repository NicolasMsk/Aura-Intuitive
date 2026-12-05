import type { SupabaseClient } from '@supabase/supabase-js';

/** Private storage, shared by every server. No consultation text in the public repository. */
export class EmailAiStore {
  private ready?: Promise<void>;
  constructor(private db: SupabaseClient, private bucket = process.env.PERSONA_BUCKET || 'ai-config') {}

  private init(): Promise<void> {
    return this.ready ??= (async () => {
      const { error } = await this.db.storage.createBucket(this.bucket, { public: false });
      if (error && !/already exists|duplicate/i.test(error.message)) throw new Error('Stockage privé indisponible.');
      const { data, error: readError } = await this.db.storage.getBucket(this.bucket);
      if (readError || data?.public !== false) throw new Error('Le stockage des brouillons doit être privé.');
    })().catch(e => { this.ready = undefined; throw e; });
  }

  async read<T>(path: string): Promise<T | null> {
    await this.init();
    const { data, error } = await this.db.storage.from(this.bucket).download('email-ai/' + path);
    if (error) {
      const original = (error as any).originalError;
      const detail = `${error.message} ${typeof original?.text === 'function' ? await original.text().catch(() => '') : ''}`;
      if (/not.?found|NoSuchKey|"statusCode":"404"/i.test(detail) || original?.status === 404) return null;
      throw new Error('Lecture du stockage des brouillons impossible.');
    }
    return JSON.parse(await data.text()) as T;
  }

  /** create=true is an atomic claim: only one worker can own a revision. */
  async write(path: string, value: unknown, create = false): Promise<boolean> {
    await this.init();
    const { error } = await this.db.storage.from(this.bucket).upload('email-ai/' + path,
      new Blob([JSON.stringify(value)], { type: 'application/json' }),
      { upsert: !create, contentType: 'application/json', cacheControl: '0' });
    if (!error) return true;
    if (create && (/already exists|duplicate|resource.*exists/i.test(error.message) || String((error as any).statusCode) === '409')) return false;
    throw new Error('Enregistrement du brouillon impossible.');
  }

  async latest<T>(folder: string): Promise<T | null> {
    await this.init();
    const { data, error } = await this.db.storage.from(this.bucket).list('email-ai/' + folder,
      { limit: 1, sortBy: { column: 'name', order: 'desc' } });
    if (error) throw new Error('Lecture des brouillons impossible.');
    return data?.[0] ? this.read<T>(folder + '/' + data[0].name) : null;
  }
}
