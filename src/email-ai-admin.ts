import { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { EmailAssistant, emailAiConfig, eligibleEmail } from './email-ai';

export function emailAiRouter(assistant: EmailAssistant, requireAdmin: RequestHandler): Router {
  const router = Router();
  router.use(requireAdmin);
  router.use(rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Trop de demandes. Réessayez dans une minute.' } }));
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  let building = false;

  router.get('/drafts', async (_req, res) => {
    try {
      const consultations = await assistant.pending();
      const drafts: Record<string, unknown> = {};
      // Limit concurrent storage reads for larger queues.
      for (let i = 0; i < consultations.length; i += 8) {
        await Promise.all(consultations.slice(i, i + 8).map(async c => { drafts[c.id] = await assistant.draft(c); }));
      }
      res.json({ ...emailAiConfig(), drafts, error: assistant.lastError });
    } catch { res.status(503).json({ error: 'Brouillons indisponibles. La rédaction manuelle reste disponible.' }); }
  });

  router.post('/drafts/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) { res.status(400).json({ error: 'Identifiant invalide.' }); return; }
    if (!Number.isInteger(req.body.revision) || req.body.revision < 0) { res.status(400).json({ error: 'Version de brouillon manquante.' }); return; }
    try {
      const c = await assistant.consultation(id);
      if (!c) { res.status(404).json({ error: 'Consultation introuvable.' }); return; }
      if (!eligibleEmail(c)) { res.status(409).json({ error: 'Cette consultation a déjà été traitée ou son offre n’est pas compatible.' }); return; }
      const draft = await assistant.request(c, true, req.body.revision);
      res.status(202).json({ draft });
    } catch (e: any) { res.status(409).json({ error: e.message }); }
  });

  router.get('/persona', async (_req, res) => {
    try { res.json({ config: await assistant.persona(), ...emailAiConfig() }); }
    catch (e: any) { res.json({ config: null, error: e.message, ...emailAiConfig() }); }
  });

  router.post('/persona/build', async (_req, res) => {
    if (building) { res.status(409).json({ error: 'Analyse des anciennes réponses déjà en cours.' }); return; }
    building = true;
    try {
      const config = await assistant.buildPersona();
      res.json({ config });
      void assistant.tick();
    } catch (e: any) { res.status(503).json({ error: e.message }); }
    finally { building = false; }
  });

  router.put('/persona', async (req, res) => {
    if (typeof req.body.persona !== 'string' || typeof req.body.version !== 'string') {
      res.status(400).json({ error: 'Persona et version requises.' }); return;
    }
    try { res.json({ config: await assistant.savePersona(req.body.persona, req.body.version) }); }
    catch (e: any) { res.status(409).json({ error: e.message }); }
  });
  return router;
}
