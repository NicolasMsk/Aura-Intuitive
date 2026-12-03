/**
 * Persona d'Aura modifiable depuis l'admin (/persona), sans déploiement.
 * Stockée dans un espace de fichiers PRIVÉ de Supabase (bucket « ai-config ») et jamais dans le dépôt GitHub (public) :
 * les conversations d'exemple peuvent être de vraies consultations (prénoms et détails changés).
 * Si rien n'est enregistré ou si Supabase ne répond pas, Aura garde la version du code (laura-persona.ts) : elle ne tombe jamais en panne.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { LAURA_SYSTEM_PROMPT, examplesText } from './laura-persona';

export type PersonaConfig = { persona: string; examples: string; savedAt: string; note: string };
export type PersonaVersion = { id: string; savedAt: string; note: string; active: boolean };

const BUCKET = process.env.PERSONA_BUCKET || 'ai-config'; // autre nom seulement pour les tests
const CURRENT = 'persona/current.json';
const INDEX = 'persona/index.json';
const versionPath = (id: string) => `persona/versions/${id}.json`;
const TTL_MS = 30_000; // une modification enregistrée s'applique tout de suite sur ce serveur, et en 30 s au plus ailleurs

export const DEFAULT_PERSONA: PersonaConfig = { persona: LAURA_SYSTEM_PROMPT, examples: examplesText(), savedAt: '', note: 'Version du code' };

/** Vérifie un texte reçu de l'admin. Renvoie le message d'erreur, ou '' si tout va bien. */
export function personaError(c: { persona?: unknown; examples?: unknown }): string {
  if (typeof c.persona !== 'string' || c.persona.trim().length < 300) return 'Le texte de la persona est vide ou trop court (300 caractères minimum).';
  if (c.persona.length > 60_000) return 'Le texte de la persona est trop long (60 000 caractères maximum).';
  if (typeof c.examples !== 'string') return 'Les conversations d\'exemple sont manquantes.';
  if (c.examples.length > 120_000) return 'Les conversations d\'exemple sont trop longues (120 000 caractères maximum).';
  return '';
}

let db: SupabaseClient | null = null;
let cached: PersonaConfig = DEFAULT_PERSONA;
let loadedAt = 0;
let loading: Promise<void> | null = null;
let bucketReady = false;

export function initPersonaStore(client: SupabaseClient): void { db = client; }

async function readJson<T>(path: string): Promise<T | null> {
  const { data, error } = await db!.storage.from(BUCKET).download(path);
  if (error || !data) {
    // Fichier ou bucket absent (rien d'enregistré encore) : Supabase renvoie une erreur dont le détail est dans la réponse HTTP d'origine.
    const orig: any = (error as any)?.originalError;
    const detail = `${error?.message ?? ''} ${typeof orig?.text === 'function' ? await orig.text().catch(() => '') : ''}`;
    if (/not.?found|NoSuchBucket|NoSuchKey|"statusCode":"404"/i.test(detail) || orig?.status === 404) return null;
    throw new Error(`lecture ${path} : ${detail.trim().slice(0, 150) || 'erreur inconnue'}`);
  }
  return JSON.parse(await data.text()) as T;
}
async function writeJson(path: string, value: unknown): Promise<void> {
  if (!bucketReady) {
    const { error } = await db!.storage.createBucket(BUCKET, { public: false });
    if (error && !/already exists|duplicate/i.test(error.message)) throw error;
    bucketReady = true;
  }
  const body = new Blob([JSON.stringify(value)], { type: 'application/json' });
  const { error } = await db!.storage.from(BUCKET).upload(path, body, { upsert: true, contentType: 'application/json', cacheControl: '0' });
  if (error) throw error;
}

async function refresh(): Promise<void> {
  try {
    // 5 s au plus : si Supabase tarde, Aura répond avec la version déjà chargée.
    const c = await Promise.race([
      readJson<PersonaConfig>(CURRENT),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), 5000).unref()),
    ]);
    cached = c && !personaError(c) ? c : DEFAULT_PERSONA;
  } catch (err: any) {
    console.error('Persona : lecture impossible, version précédente gardée :', String(err?.message ?? err).slice(0, 200));
  }
  loadedAt = Date.now();
}

/** Persona utilisée pour les réponses (relue au plus toutes les 30 s). */
export async function activePersona(): Promise<PersonaConfig> {
  if (db && Date.now() - loadedAt > TTL_MS) {
    loading ??= refresh().finally(() => { loading = null; });
    await loading;
  }
  return cached;
}

export async function listVersions(): Promise<PersonaVersion[]> {
  return (await readJson<PersonaVersion[]>(INDEX)) ?? [];
}

export async function loadVersion(id: string): Promise<PersonaConfig | null> {
  if (!/^[\w-]{1,60}$/.test(id)) return null;
  return readJson<PersonaConfig>(versionPath(id));
}

/** Enregistre une version (toujours gardée dans l'historique) et, si demandé, l'active pour les vraies conversations. */
export async function saveVersion(input: { persona: string; examples: string; note?: string }, activate: boolean): Promise<PersonaVersion> {
  if (!db) throw new Error('Persona : Supabase non initialisé');
  const err = personaError(input);
  if (err) throw new Error(err);
  const savedAt = new Date().toISOString();
  const id = savedAt.replace(/[:.]/g, '-');
  const config: PersonaConfig = { persona: input.persona, examples: input.examples, savedAt, note: String(input.note ?? '').slice(0, 120) };
  await writeJson(versionPath(id), config);
  const index = (await listVersions()).map((v) => (activate ? { ...v, active: false } : v));
  const version: PersonaVersion = { id, savedAt, note: config.note, active: activate };
  await writeJson(INDEX, [version, ...index].slice(0, 200));
  if (activate) {
    await writeJson(CURRENT, config);
    cached = config; loadedAt = Date.now();
  }
  return version;
}

/** Réactive une version de l'historique. */
export async function activateVersion(id: string): Promise<PersonaConfig> {
  const config = await loadVersion(id);
  if (!config || personaError(config)) throw new Error('Version introuvable');
  await writeJson(CURRENT, config);
  await writeJson(INDEX, (await listVersions()).map((v) => ({ ...v, active: v.id === id })));
  cached = config; loadedAt = Date.now();
  return config;
}

/** Revient à la version du code (laura-persona.ts). */
export async function resetToDefault(): Promise<void> {
  if (!db) return;
  await db.storage.from(BUCKET).remove([CURRENT]);
  await writeJson(INDEX, (await listVersions()).map((v) => ({ ...v, active: false })));
  cached = DEFAULT_PERSONA; loadedAt = Date.now();
}
