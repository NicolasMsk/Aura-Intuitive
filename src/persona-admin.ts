/**
 * Routes de la page admin /persona : lire, enregistrer, versions, et conversation de test.
 * Montées par server.ts sous /api/admin/persona, derrière requireAdmin.
 */
import express, { Router, Request, Response, RequestHandler } from 'express';
import { generateReply, humanize, splitParts } from './ai';
import { stripPeriods, type Profile } from './ai-brain';
import { activePersona, listVersions, loadVersion, saveVersion, activateVersion, resetToDefault, personaError, DEFAULT_PERSONA } from './persona-store';

const fail = (res: Response, status: number, e: any, prefix = '') => res.status(status).json({ error: `${prefix}${String(e?.message ?? e).slice(0, 200)}` });

/**
 * Onglet Laura (bot Voyance Tchat) : mêmes routes, relayées vers la page de contrôle de son serveur. Ses versions restent là-bas
 * et le test tourne avec son vrai code (pseudo, visites, historique de la plateforme, Grok). Seules les routes persona, Mémoire et Analytics
 * (lecture) passent (jamais pause / reprise, ni effacement). L'adresse, secrète, est dans LAURA_CONTROL_URL (https://…/<lien secret>) et jamais dans le code ni les erreurs.
 */
async function relayLaura(req: Request, res: Response): Promise<void> {
  // Tolère un copier-coller imparfait : guillemets, « LAURA_CONTROL_URL= » recopié avec la valeur, espaces, barre finale.
  const raw = process.env.LAURA_CONTROL_URL;
  const base = String(raw ?? '').trim().replace(/^LAURA_CONTROL_URL\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+\/[^/\s]{20,}$/.test(base)) {
    res.status(503).json({ error: raw === undefined || !raw.trim()
      ? "Laura n'est pas branchée : la variable LAURA_CONTROL_URL n'existe pas dans Railway (sa valeur est à la fin du fichier .env)."
      : "Laura n'est pas branchée : la variable LAURA_CONTROL_URL de Railway est mal écrite. Il faut exactement https://51-158-179-101.sslip.io/ suivi du lien secret (voir la fin du fichier .env)." });
    return;
  }
  const path = req.path === '/' ? '' : req.path;
  const analytics = path === '/analytics';
  const allowed = req.method === 'GET' ? /^(\/versions\/[\w-]{1,60}|\/analytics|\/credits)?$/.test(path)
    // Mémoire : lecture, simulation et mémorisation seulement (oublier / purger restent des commandes sur le serveur de Laura).
    : req.method === 'POST' ? /^(\/activate\/[\w-]{1,60}|\/reset|\/test|\/memoire\/(simuler|voir|profil|memoriser))?$/.test(path) : false;
  if (!allowed) { res.status(404).json({ error: 'Introuvable.' }); return; }
  const period = req.query.period ?? 'month';
  // Plateforme (Analytics et gains seulement) : laura = Voyance Tchat, stella = monsitevoyance (onglet /stella/ du même lien).
  const site = req.query.site ?? 'laura';
  const stats = analytics || path === '/credits';
  if (stats && (typeof site !== 'string' || !['laura', 'stella'].includes(site) || Object.keys(req.query).some((key) => key !== 'period' && key !== 'site'))) {
    res.status(400).json({ error: 'Plateforme invalide.' }); return;
  }
  if (analytics && (typeof period !== 'string' || !['day', 'week', 'month'].includes(period))) {
    res.status(400).json({ error: 'Période invalide.' }); return;
  }
  const siteBase = site === 'stella' ? `${base}/stella` : base;
  try {
    const post = req.method === 'POST';
    // Crédits : solde de gains relevé toutes les heures par l'agent de chaque site (lecture seule).
    const r = await fetch(analytics ? `${siteBase}/api/analytics?period=${encodeURIComponent(String(period))}` : path === '/credits' ? `${siteBase}/api/credits` : `${base}/api/persona${path}`, {
      method: req.method,
      headers: post ? { 'Content-Type': 'application/json' } : undefined,
      body: post ? JSON.stringify(req.body ?? {}) : undefined,
      // Test : une réponse de l'IA ; simuler / mémoriser : extraction de toutes ses consultations par le modèle.
      signal: AbortSignal.timeout(path === '/test' ? 90_000 : /^\/memoire\/(simuler|memoriser)$/.test(path) ? 120_000 : 20_000),
      ...(analytics ? { redirect: 'error' as const } : {}),
    });
    if (analytics) {
      res.setHeader('Cache-Control', 'no-store');
      if (!r.ok) {
        res.status(503).json({ error: r.status === 404
          ? "Le suivi des coûts n’est pas encore disponible sur le serveur de Laura. La collecte doit y être activée avant de voir les chiffres ici."
          : 'Les Analytics de Laura sont temporairement indisponibles. Réessaie dans quelques instants.',
          code: r.status === 404 ? 'ANALYTICS_NOT_INSTALLED' : 'ANALYTICS_UNAVAILABLE' });
        return;
      }
      const data: any = await r.json().catch(() => null);
      if (!data || typeof data.summary?.calls !== 'number' || !data.summary.avg_tokens || !data.summary.token_coverage || !data.summary.latency_ms || !data.periods?.day || !data.periods?.week || !data.periods?.month || !Array.isArray(data.daily) || !data.by_kind || !data.pipeline) {
        res.status(502).json({ error: 'Le serveur de Laura ne renvoie pas encore des Analytics compatibles.', code: 'ANALYTICS_INCOMPATIBLE' });
        return;
      }
      res.json(data); return;
    }
    const text = await r.text();
    let data: unknown;
    try { data = JSON.parse(text); }
    catch { data = { error: `Le serveur de Laura a répondu ${r.status}${r.status === 404 ? ' (lien LAURA_CONTROL_URL faux ?)' : ''}.` }; }
    res.status(r.status).json(data);
  } catch (e: any) {
    fail(res, 502, e?.name === 'TimeoutError' ? 'délai dépassé' : 'connexion impossible', 'Serveur de Laura injoignable : ');
  }
}

export function personaRouter(requireAdmin: RequestHandler): Router {
  const r = Router();
  r.use(express.json({ limit: '1mb' })); // déjà lu par server.ts (avant son lecteur général à 100 Ko) ; ici pour les tests du module seul
  r.use(requireAdmin);
  r.use('/laura', (req, res) => { void relayLaura(req, res); });

  r.get('/', async (_req: Request, res: Response) => {
    try { res.json({ active: await activePersona(), versions: await listVersions(), defaults: DEFAULT_PERSONA }); }
    catch (e) { fail(res, 500, e, 'Lecture impossible : '); }
  });

  r.get('/versions/:id', async (req: Request, res: Response) => {
    const v = await loadVersion(String(req.params.id)).catch(() => null);
    if (!v) { res.status(404).json({ error: 'Version introuvable.' }); return; }
    res.json(v);
  });

  r.post('/', async (req: Request, res: Response) => {
    const { persona, examples, note, activate } = req.body ?? {};
    const err = personaError({ persona, examples });
    if (err) { res.status(400).json({ error: err }); return; }
    try { res.json({ version: await saveVersion({ persona, examples, note }, activate !== false) }); }
    catch (e) { fail(res, 500, e, 'Enregistrement impossible : '); }
  });

  r.post('/activate/:id', async (req: Request, res: Response) => {
    try { res.json({ active: await activateVersion(String(req.params.id)) }); }
    catch (e) { fail(res, 400, e); }
  });

  r.post('/reset', async (_req: Request, res: Response) => {
    try { await resetToDefault(); res.json({ active: DEFAULT_PERSONA }); }
    catch (e) { fail(res, 500, e); }
  });

  /** Conversation de test : la persona du formulaire (même non enregistrée) et un profil de cliente choisi. Rien n'est enregistré ni envoyé. */
  r.post('/test', async (req: Request, res: Response) => {
    const { persona, examples, history, profile, firstName } = req.body ?? {};
    const err = personaError({ persona, examples });
    if (err) { res.status(400).json({ error: err }); return; }
    const msgs = (Array.isArray(history) ? history : []).slice(-80)
      .filter((m: any) => (m?.sender === 'client' || m?.sender === 'laura') && typeof m.body === 'string' && m.body.trim())
      .map((m: any, i: number) => ({ id: String(i + 1), sender: m.sender as 'client' | 'laura', body: String(m.body).slice(0, 2000), created_at: new Date().toISOString() }));
    const p = profile ?? {};
    const hours = p.hoursSinceLast === null || p.hoursSinceLast === '' || p.hoursSinceLast === undefined ? NaN : Number(p.hoursSinceLast);
    const prof: Profile = {
      memory: String(p.memory ?? '').slice(0, 9000),
      visits: Math.max(0, Math.min(500, Number(p.visits) || 0)),
      hoursSinceLast: Number.isFinite(hours) && hours >= 0 ? hours : null,
      lastTopic: '',
      tutoie: !!p.tutoie,
    };
    try {
      const t = Date.now();
      const out = await generateReply(msgs, String(firstName ?? '').slice(0, 40), prof, 'no', { persona, examples });
      res.json({ parts: humanize(splitParts(out.body)).map(stripPeriods).filter(Boolean), provider: out.provider, ms: Date.now() - t });
    } catch (e) { fail(res, 502, e, "L'IA n'a pas répondu : "); }
  });

  return r;
}
