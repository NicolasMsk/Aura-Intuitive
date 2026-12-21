/**
 * Alerte par e-mail aux administrateurs : chaque paiement et chaque inscription.
 * Les adresses ne sont PAS dans le code (dépôt public) : variable ADMIN_NOTIFY_EMAILS (séparées par des virgules),
 * sinon le fichier notify/admins.json du bucket privé « ai-config » de Supabase (["a@x.fr", "b@y.fr"]).
 * Une alerte ratée ne bloque jamais un paiement ni une inscription : l'erreur est seulement notée dans les logs.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Resend } from 'resend';

const BUCKET = process.env.PERSONA_BUCKET || 'ai-config';
const PATH = 'notify/admins.json';
const TTL_MS = 5 * 60_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let cached: string[] = [];
let loadedAt = 0;

export function parseRecipients(value: unknown): string[] {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  return [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter((x) => EMAIL_RE.test(x)))].slice(0, 10);
}

async function recipients(db: SupabaseClient): Promise<string[]> {
  const fromEnv = parseRecipients(process.env.ADMIN_NOTIFY_EMAILS);
  if (fromEnv.length) return fromEnv;
  if (Date.now() - loadedAt < TTL_MS) return cached;
  loadedAt = Date.now();
  try {
    const { data, error } = await db.storage.from(BUCKET).download(PATH);
    cached = error || !data ? [] : parseRecipients(JSON.parse(await data.text()));
  } catch (err: any) {
    console.error('Alertes admin : liste illisible :', String(err?.message ?? err).slice(0, 150));
  }
  return cached;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const euros = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',').replace(',00', '')} €`;

/** Petit e-mail d'alerte : un titre et quelques lignes « libellé : valeur ». */
export function alertHtml(title: string, rows: Array<[string, unknown]>, appUrl: string, link: { path: string; label: string } = { path: '/admin.html', label: "Ouvrir l'admin" }): string {
  const lines = rows.filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#8a7178">${esc(k)}</td><td style="padding:4px 0"><strong>${esc(v)}</strong></td></tr>`).join('');
  return `<!doctype html><html lang="fr"><body style="margin:0;padding:24px;background:#f6f0ec;font-family:Arial,sans-serif;color:#2b1a20">
<div style="max-width:520px;margin:auto;background:#fff;border-radius:14px;padding:22px 24px">
<p style="margin:0 0 6px;color:#7b2d3f;font-size:13px">✦ Aura Intuitive · alerte</p>
<h1 style="margin:0 0 14px;font-size:20px;color:#5c1a2e">${esc(title)}</h1>
<table role="presentation" style="font-size:15px;border-collapse:collapse">${lines}</table>
<p style="margin:18px 0 0;font-size:13px"><a href="${esc(appUrl)}${esc(link.path)}" style="color:#7b2d3f">${esc(link.label)}</a></p>
</div></body></html>`;
}

/** Envoie l'alerte sans jamais lever d'erreur. */
export async function notifyAdmins(deps: { db: SupabaseClient; resend: Resend; from: string }, subject: string, html: string): Promise<void> {
  try {
    const to = await recipients(deps.db);
    if (!to.length) return;
    const { error } = await deps.resend.emails.send({ from: deps.from, to, subject, html });
    if (error) console.error(`Alerte admin « ${subject} » refusée :`, error.message);
  } catch (err: any) {
    console.error(`Alerte admin « ${subject} » non envoyée :`, String(err?.message ?? err).slice(0, 150));
  }
}
