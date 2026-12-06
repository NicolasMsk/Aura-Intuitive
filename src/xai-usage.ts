/**
 * Coûts Grok facturés par xAI (API de gestion, POST /v1/billing/teams/{team}/usage), pour la page admin /laura-analytics.
 * Une seule clé Grok sert à Aura et à Laura : on les sépare par l'IP d'appel (serveur de Laura = LAURA_SERVER_IP).
 * La clé de gestion (XAI_MANAGEMENT_KEY, créée dans console.x.ai) reste côté serveur, jamais renvoyée ni journalisée.
 */
import { Router, Request, Response, RequestHandler } from 'express';

const API = 'https://management-api.x.ai/v1';
const TZ = 'Europe/Paris';
const cache = new Map<string, { at: number; data: unknown }>();
let teamId = '';

const env = (k: string) => (process.env[k] ?? '').trim().replace(/^["']|["']$/g, '');

async function team(): Promise<string> {
  if (env('XAI_TEAM_ID')) return env('XAI_TEAM_ID');
  if (teamId) return teamId;
  // L'équipe de la clé Grok du site (GET /v1/api-key) : aucun réglage de plus.
  const r = await fetch('https://api.x.ai/v1/api-key', { headers: { Authorization: `Bearer ${env('XAI_API_KEY')}` }, signal: AbortSignal.timeout(10_000) });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || typeof d.team_id !== 'string') throw new Error('équipe xAI introuvable avec XAI_API_KEY');
  return (teamId = d.team_id);
}

/** « YYYY-MM-DD 00:00:00 » à Paris, il y a `daysBack` jours. */
function parisDay(daysBack: number): string {
  const d = new Date(Date.now() - daysBack * 86_400_000);
  return `${d.toLocaleDateString('en-CA', { timeZone: TZ })} 00:00:00`;
}

async function query(team: string, key: string, days: number, groupBy: string[]) {
  const body = { analyticsRequest: {
    timeRange: { startTime: parisDay(days - 1), endTime: parisDay(-1), timezone: TZ },
    timeUnit: 'TIME_UNIT_DAY',
    values: ['usd', 'units', 'transactions'].map((name) => ({ name, aggregation: 'AGGREGATION_SUM' })),
    groupBy, filters: [] } };
  const r = await fetch(`${API}/billing/teams/${encodeURIComponent(team)}/usage`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  return { status: r.status, data: await r.json().catch(() => null) as any };
}

export function xaiUsageRouter(requireAdmin: RequestHandler): Router {
  const r = Router();
  r.use(requireAdmin);
  r.get('/', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const days = Number(req.query.days ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > 90) { res.status(400).json({ error: 'Période invalide (1 à 90 jours).' }); return; }
    const key = env('XAI_MANAGEMENT_KEY');
    if (!key) {
      res.status(503).json({ code: 'XAI_MANAGEMENT_KEY_MISSING', error: 'Clé de gestion xAI absente : ajoute XAI_MANAGEMENT_KEY dans les variables Railway.' });
      return;
    }
    const hit = cache.get(String(days));
    if (hit && Date.now() - hit.at < 5 * 60_000) { res.json(hit.data); return; }
    try {
      const t = await team();
      // Par modèle / type d'usage et par IP (Aura ou Laura) ; si l'IP n'est pas acceptée, par modèle seulement.
      let byIp = true, q = await query(t, key, days, ['description', 'request_ip']);
      if (q.status === 400) { byIp = false; q = await query(t, key, days, ['description']); }
      if (q.status === 401 || q.status === 403) {
        res.status(502).json({ code: 'XAI_MANAGEMENT_KEY_REFUSED', error: 'xAI refuse la clé de gestion (droit de lecture de la facturation manquant ?).' }); return;
      }
      if (q.status !== 200 || !Array.isArray(q.data?.timeSeries)) {
        res.status(502).json({ code: 'XAI_USAGE_UNAVAILABLE', error: `Facturation xAI indisponible (HTTP ${q.status}).` }); return;
      }
      const lauraIp = env('LAURA_SERVER_IP') || '51.158.179.101';
      const rows: { date: string; description: string; app: string; usd: number; units: number; requests: number }[] = [];
      for (const s of q.data.timeSeries) {
        const description = String(s.group?.[0] ?? '—').slice(0, 120);
        const app = !byIp ? 'Toutes' : String(s.group?.[1] ?? '') === lauraIp ? 'Laura' : 'Aura';
        for (const p of s.dataPoints ?? []) {
          const [usd, units, requests] = (p.values ?? []).map((v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0));
          if (!usd && !units && !requests) continue;
          rows.push({ date: new Date(p.timestamp).toLocaleDateString('en-CA', { timeZone: TZ }), description, app, usd: usd ?? 0, units: units ?? 0, requests: requests ?? 0 });
        }
      }
      const data = { days, timezone: TZ, byIp, limitReached: Boolean(q.data.limitReached), fetchedAt: new Date().toISOString(), rows };
      cache.set(String(days), { at: Date.now(), data });
      res.json(data);
    } catch (e: any) {
      res.status(502).json({ code: 'XAI_USAGE_UNAVAILABLE', error: `Facturation xAI indisponible : ${String(e?.message ?? e).slice(0, 120)}` });
    }
  });
  return r;
}
