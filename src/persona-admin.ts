/**
 * Routes de la page admin /persona : lire, enregistrer, versions, et conversation de test.
 * Montées par server.ts sous /api/admin/persona, derrière requireAdmin.
 */
import express, { Router, Request, Response, RequestHandler } from 'express';
import { generateReply, humanize, splitParts } from './ai';
import { stripPeriods, type Profile } from './ai-brain';
import { activePersona, listVersions, loadVersion, saveVersion, activateVersion, resetToDefault, personaError, DEFAULT_PERSONA } from './persona-store';

const fail = (res: Response, status: number, e: any, prefix = '') => res.status(status).json({ error: `${prefix}${String(e?.message ?? e).slice(0, 200)}` });

export function personaRouter(requireAdmin: RequestHandler): Router {
  const r = Router();
  r.use(express.json({ limit: '1mb' })); // déjà lu par server.ts (avant son lecteur général à 100 Ko) ; ici pour les tests du module seul
  r.use(requireAdmin);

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
