/* ═══════════════════════════════════════════════════════
   AURA INTUITIVE — Espace client
   Comptes, session signée, offres, paiements, e-mails.
   ═══════════════════════════════════════════════════════ */

import { Router, Request, Response, NextFunction } from 'express';
import { randomBytes, scrypt as scryptCb, createHash, createHmac, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import rateLimit from 'express-rate-limit';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Resend } from 'resend';
import { notifyAdmins, alertHtml } from './admin-notify';

export const CHRISTMAS_MINUTES = 10;
export const CHRISTMAS_KEY = 'noel2026:';
const CHRISTMAS_UNTIL_DEFAULT = '2027-01-02T00:00:00+01:00'; // offre valable jusqu'au 1er janvier inclus

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface AccountUser {
  id: string;
  email: string;
  name: string;
  balance_seconds: number;
  password_hash: string;
  marketing_opt_in: boolean;
  created_at: string;
}

interface Deps {
  db: SupabaseClient;
  stripe: Stripe;
  resend: Resend;
  appUrl: string;
  emailFrom: string;
  secure: boolean;
}

const COOKIE = 'aura_user';
const SESSION_DAYS = 30;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const USER_COLS = 'id,email,name,balance_seconds,password_hash,marketing_opt_in,created_at';

/* ── Mots de passe (scrypt, sel aléatoire) ──────────── */

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltHex, keyHex] = stored.split('$');
  if (algo !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && timingSafeEqual(expected, key);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/* ── Formatage ──────────────────────────────────────── */

export const formatDuration = (seconds: number): string => {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m} min ${String(s).padStart(2, '0')} s` : `${m} min`;
};
const euros = (cents: number) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/* ── Gabarit e-mail ─────────────────────────────────── */

function emailLayout(title: string, body: string, cta?: { label: string; url: string }): string {
  const button = cta
    ? `<p style="text-align:center;margin:28px 0 8px"><a href="${esc(cta.url)}" style="display:inline-block;background:#7b2d3f;color:#fff;text-decoration:none;padding:13px 26px;border-radius:999px;font-weight:600">${esc(cta.label)}</a></p>`
    : '';
  return `<!doctype html><html lang="fr"><body style="margin:0;background:#f6f0ec;font-family:Inter,Arial,sans-serif;color:#2b1a20">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:16px;overflow:hidden">
<tr><td style="background:#5c1a2e;padding:22px 28px;color:#e8c99b;font-family:Georgia,serif;font-size:20px">✦ Aura Intuitive</td></tr>
<tr><td style="padding:28px">
<h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 16px;color:#5c1a2e">${esc(title)}</h1>
<div style="font-size:15px;line-height:1.6">${body}</div>${button}
</td></tr>
<tr><td style="padding:16px 28px;background:#faf6f3;font-size:12px;color:#8a7178">Aura Intuitive · voyance &amp; guidance en ligne<br>Cet e-mail concerne votre compte client.</td></tr>
</table></td></tr></table></body></html>`;
}

/** E-mail « Aura vous a répondu » : notification seule, la réponse se lit dans l'espace client. */
export function answerNoticeEmail(name: string, service: string, url: string): string {
  return emailLayout('Aura vous a répondu ✦',
    `<p>Bonjour ${esc(name || '')},</p>
     <p>Aura a répondu à votre <strong>${esc(service)}</strong>. Sa guidance vous attend dans votre espace personnel, où elle restera disponible pour la relire quand vous le souhaitez.</p>
     <p style="color:#8a7178;font-size:13px">Par discrétion, la réponse n'est pas recopiée dans cet e-mail. Si vous n'avez pas encore d'espace, vous pourrez le créer en quelques secondes avec cette adresse.</p>`,
    { label: 'Lire ma réponse', url });
}

/** Ajoute à l'e-mail de réponse d’Aura un lien vers l'espace client. */
export function withAccountInvite(html: string, hasAccount: boolean, appUrl: string): string {
  const text = hasAccount
    ? `Cette guidance est aussi enregistrée dans <a href="${appUrl}/compte" style="color:#7b2d3f;font-weight:600">votre espace client</a>, avec l'historique de vos échanges. Une nouvelle question ? Votre prochaine Consultation Ressenti est à 5 €.`
    : `Gardez vos guidances au même endroit : <a href="${appUrl}/compte?inscription" style="color:#7b2d3f;font-weight:600">créez votre espace client</a> en 30 secondes pour retrouver vos réponses et suivre vos consultations.`;
  const block = `<div style="max-width:560px;margin:24px auto 0;padding:18px 22px;border:1px solid #e8c99b;border-radius:14px;font-family:Inter,Arial,sans-serif;font-size:14px;line-height:1.55;color:#2b1a20;background:#fffaf5">${text}</div>`;
  const i = html.lastIndexOf('</body>');
  return i >= 0 ? html.slice(0, i) + block + html.slice(i) : html + block;
}

/* ═══════════════════════════════════════════════════════ */

export function installAccount({ db, stripe, resend, appUrl, emailFrom, secure }: Deps) {
  const router = Router();
  const secret = process.env.ACCOUNT_SESSION_SECRET || process.env.CHAT_COOKIE_SECRET || process.env.ADMIN_PASSWORD!;
  if (!process.env.ACCOUNT_SESSION_SECRET) console.warn('⚠️  ACCOUNT_SESSION_SECRET non défini — secret de repli utilisé pour les sessions client.');

  const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
  const ok = <T>(r: { data: T; error: any }): T => { if (r.error) throw new Error(r.error.message); return r.data; };

  /* ── Session signée : uid.expiry.hmac(uid.expiry.passwordFingerprint) ── */

  const fingerprint = (u: AccountUser) => sha256(u.password_hash).slice(0, 16);
  const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('hex');

  function setSession(res: Response, user: AccountUser): void {
    const exp = Date.now() + SESSION_DAYS * 86400000;
    const sig = sign(`${user.id}.${exp}.${fingerprint(user)}`);
    res.cookie(COOKIE, `${user.id}.${exp}.${sig}`, { httpOnly: true, sameSite: 'lax', secure, maxAge: SESSION_DAYS * 86400000, path: '/' });
  }
  const clearSession = (res: Response) => res.clearCookie(COOKIE, { path: '/' });

  const cache = new WeakMap<Request, Promise<AccountUser | null>>();
  function currentUser(req: Request): Promise<AccountUser | null> {
    let p = cache.get(req);
    if (!p) {
      p = (async () => {
        const raw = (req.headers.cookie ?? '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) ?? '';
        const [id, exp, sig] = decodeURIComponent(raw).split('.');
        if (!id || !exp || !sig || !/^[0-9a-f-]{36}$/i.test(id) || !/^[a-f0-9]{64}$/.test(sig) || Number(exp) < Date.now()) return null;
        const { data } = await db.from('users').select(USER_COLS).eq('id', id).maybeSingle();
        if (!data) return null;
        const user = data as AccountUser;
        const expected = sign(`${id}.${exp}.${fingerprint(user)}`);
        return timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? user : null;
      })().catch(() => null);
      cache.set(req, p);
    }
    return p;
  }

  async function requireUser(req: Request, res: Response): Promise<AccountUser | null> {
    const user = await currentUser(req);
    if (!user) res.status(401).json({ error: 'Connectez-vous à votre compte.' });
    return user;
  }

  const publicUser = (u: AccountUser) => ({ id: u.id, email: u.email, name: u.name, balance_seconds: u.balance_seconds, marketing_opt_in: u.marketing_opt_in, created_at: u.created_at });
  const unsubscribeToken = (userId: string) => sign('unsubscribe.' + userId).slice(0, 32);
  const unsubscribeUrl = (userId: string) => `${appUrl}/api/account/unsubscribe?u=${userId}&t=${unsubscribeToken(userId)}`;
  /** Un client « fidèle » a déjà reçu au moins une réponse d’Aura. */
  async function isReturning(userId: string): Promise<boolean> {
    const { count } = await db.from('consultations').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'answered');
    return (count ?? 0) > 0;
  }

  /* ── Rattachement des consultations passées sans compte ──
     Le lien est envoyé à l'adresse concernée : l'ouvrir prouve qu'on la possède.
     Format : base64url(email).expiration.signature */
  function claimToken(email: string, days = 90): string {
    const e = Buffer.from(email.trim().toLowerCase()).toString('base64url');
    const exp = Date.now() + days * 86400000;
    return `${e}.${exp}.${sign(`claim.${e}.${exp}`).slice(0, 40)}`;
  }
  function readClaimToken(token: string): string | null {
    const [e, exp, sig] = token.split('.');
    if (!e || !exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return null;
    const expected = sign(`claim.${e}.${exp}`).slice(0, 40);
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const email = Buffer.from(e, 'base64url').toString('utf8');
    return EMAIL_RE.test(email) ? email : null;
  }
  // Correspondance exacte, insensible à la casse : on échappe les jokers de ILIKE.
  const likeExact = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);
  async function claimConsultations(userId: string, email: string): Promise<number> {
    let total = 0;
    for (const col of ['email', 'customer_email']) {
      const rows = ok(await db.from('consultations').update({ user_id: userId }).is('user_id', null).ilike(col, likeExact(email)).select('id')) as any[];
      total += rows?.length ?? 0;
    }
    return total;
  }
  async function unclaimedCount(email: string): Promise<number> {
    let total = 0;
    for (const col of ['email', 'customer_email']) {
      const { count } = await db.from('consultations').select('id', { count: 'exact', head: true }).is('user_id', null).ilike(col, likeExact(email));
      total += count ?? 0;
    }
    return total;
  }

  async function sendMail(to: string, subject: string, html: string): Promise<void> {
    try {
      // Le SDK Resend renvoie ses erreurs au lieu de les lever.
      const { error } = await resend.emails.send({ from: emailFrom, to, subject, html });
      if (error) console.error(`⚠️  E-mail "${subject}" refusé par Resend:`, error.message);
    } catch (err: any) {
      console.error(`⚠️  E-mail "${subject}" non envoyé:`, err.message);
    }
  }

  /* ── Limites de débit ── */
  const limiter = (max: number, minutes = 15) => rateLimit({
    windowMs: minutes * 60000, max, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Trop de tentatives. Réessayez dans quelques minutes.' },
  });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Protection CSRF : les écritures doivent venir du site lui-même.
    const origin = req.get('origin');
    if (req.method !== 'GET' && origin && origin !== new URL(appUrl).origin) { res.status(403).json({ error: 'Origine refusée.' }); return; }
    next();
  });

  /* ── Inscription ── */
  router.post('/register', limiter(10, 60), wrap(async (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    const name = String(req.body.name ?? '').trim();
    const password = String(req.body.password ?? '');
    if (!EMAIL_RE.test(email) || email.length > 254) { res.status(400).json({ error: 'Adresse e-mail invalide.' }); return; }
    if (!name || name.length > 80) { res.status(400).json({ error: 'Indiquez votre prénom (80 caractères maximum).' }); return; }
    if (password.length < 8 || password.length > 200) { res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' }); return; }
    if (req.body.cgv !== true) { res.status(400).json({ error: 'Cochez la case pour accepter les conditions générales de vente.' }); return; }

    const { data, error } = await db.from('users').insert({ email, name, password_hash: await hashPassword(password), marketing_opt_in: req.body.marketing_opt_in === true }).select(USER_COLS).single();
    if (error) {
      if (error.code === '23505') { res.status(409).json({ error: 'Un compte existe déjà avec cette adresse. Connectez-vous ou réinitialisez votre mot de passe.' }); return; }
      throw new Error(error.message);
    }
    const user = data as AccountUser;
    setSession(res, user);
    // Consultations offertes à cette adresse depuis l'admin : elles l'attendent dans son espace dès l'inscription.
    const gifts = await attachGifts(user.id, user.email).catch((e) => { console.error('Cadeaux à l’inscription:', e.message); return 0; });
    const noel = await christmasGift(user.id).catch((e) => { console.error('Offre de Noël:', e.message); return false; });
    await sendMail(user.email, 'Bienvenue sur Aura Intuitive ✦', emailLayout(`Bienvenue ${user.name}`,
      `<p>Votre compte client est créé. Vous pouvez désormais :</p>
       ${noel ? `<p><strong>🎄 Offre spéciale Noël : ${CHRISTMAS_MINUTES} minutes de tchat avec Aura sont déjà sur votre compte.</strong> Elles vous attendent, il suffit de venir lui écrire.</p>` : ''}
       ${gifts ? `<p><strong>${gifts === 1 ? 'Une consultation offerte vous attend' : `${gifts} consultations offertes vous attendent`}</strong> dans votre espace : écrivez votre question quand vous le souhaitez.</p>` : ''}
       <ul><li>acheter des minutes de chat avec Aura et suivre votre solde ;</li>
       <li>commander une consultation par e-mail (Oui / Non ou Ressenti) ;</li>
       <li>retrouver l'historique de vos consultations et de vos paiements.</li></ul>`,
      { label: 'Accéder à mon espace', url: `${appUrl}/compte` }));
    void notifyAdmins({ db, resend, from: emailFrom }, `Nouvelle inscription : ${user.name}`,
      alertHtml('Nouvelle inscription', [['Prénom', user.name], ['E-mail', user.email], ['Nouvelles par e-mail', user.marketing_opt_in ? 'oui' : 'non']], appUrl));
    res.json({ user: publicUser(user), gifts, christmas_minutes: noel ? CHRISTMAS_MINUTES : 0 });
  }));

  /* ── Offre spéciale Noël : 10 minutes de tchat offertes à chaque compte (nouvelles inscriptions et comptes existants) ──
     Même clé pour les deux (noel2026:<compte>) : jamais offertes deux fois. Fin de l'offre : CHRISTMAS_GIFT_UNTIL (date ISO). */
  async function christmasGift(userId: string): Promise<boolean> {
    if (Date.now() >= Date.parse(process.env.CHRISTMAS_GIFT_UNTIL || CHRISTMAS_UNTIL_DEFAULT)) return false;
    const ins = await db.from('transactions').insert({ user_id: userId, kind: 'adjustment', seconds_delta: CHRISTMAS_MINUTES * 60, stripe_session_id: CHRISTMAS_KEY + userId });
    if (ins.error) return false; // déjà offertes
    const { data: u } = await db.from('users').select('balance_seconds').eq('id', userId).single();
    await db.from('users').update({ balance_seconds: (u?.balance_seconds ?? 0) + CHRISTMAS_MINUTES * 60, updated_at: new Date().toISOString() }).eq('id', userId);
    return true;
  }

  /* ── Connexion / déconnexion ── */
  router.post('/login', limiter(10), wrap(async (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    const password = String(req.body.password ?? '');
    const { data } = await db.from('users').select(USER_COLS).eq('email', email).maybeSingle();
    const user = data as AccountUser | null;
    // Toujours calculer un hachage pour ne pas révéler l'existence du compte par le temps de réponse.
    const valid = user ? await verifyPassword(password, user.password_hash) : (await hashPassword(password), false);
    if (!user || !valid) { res.status(401).json({ error: 'E-mail ou mot de passe incorrect.' }); return; }
    setSession(res, user);
    res.json({ user: publicUser(user) });
  }));

  router.post('/logout', (_req, res) => { clearSession(res); res.json({ success: true }); });

  /* ── Mot de passe oublié ── */
  router.post('/forgot', limiter(5), wrap(async (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    const generic = { success: true, message: 'Si un compte existe pour cette adresse, un e-mail de réinitialisation vient d\'être envoyé.' };
    if (!EMAIL_RE.test(email)) { res.json(generic); return; }
    const { data } = await db.from('users').select('id,name,email').eq('email', email).maybeSingle();
    if (data) {
      const token = randomBytes(32).toString('hex');
      ok(await db.from('password_resets').insert({ token_hash: sha256(token), user_id: data.id, expires_at: new Date(Date.now() + 3600000).toISOString() }));
      const url = `${appUrl}/reinitialiser-mot-de-passe?token=${token}`;
      await sendMail(data.email, 'Réinitialisation de votre mot de passe — Aura Intuitive', emailLayout('Réinitialiser votre mot de passe',
        `<p>Bonjour ${esc(data.name)},</p><p>Vous avez demandé à réinitialiser votre mot de passe. Ce lien est valable <strong>1 heure</strong> et ne fonctionne qu'une fois.</p>
         <p style="color:#8a7178;font-size:13px">Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail : votre mot de passe reste inchangé.</p>`,
        { label: 'Choisir un nouveau mot de passe', url }));
    }
    res.json(generic);
  }));

  router.post('/reset', limiter(10), wrap(async (req, res) => {
    const token = String(req.body.token ?? '');
    const password = String(req.body.password ?? '');
    if (!/^[a-f0-9]{64}$/.test(token)) { res.status(400).json({ error: 'Lien invalide ou expiré.' }); return; }
    if (password.length < 8 || password.length > 200) { res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' }); return; }
    // Consommation atomique du jeton : une seule requête peut le marquer utilisé.
    const used = ok(await db.from('password_resets').update({ used_at: new Date().toISOString() })
      .eq('token_hash', sha256(token)).is('used_at', null).gt('expires_at', new Date().toISOString()).select('user_id'));
    if (!used || !used.length) { res.status(400).json({ error: 'Lien invalide ou expiré. Refaites une demande.' }); return; }
    const userId = used[0]!.user_id;
    const user = ok(await db.from('users').update({ password_hash: await hashPassword(password), updated_at: new Date().toISOString() })
      .eq('id', userId).select(USER_COLS).single()) as AccountUser;
    await db.from('password_resets').delete().eq('user_id', userId).is('used_at', null);
    setSession(res, user);
    res.json({ user: publicUser(user) });
  }));

  /* ── Tableau de bord ── */
  router.get('/me', wrap(async (req, res) => {
    const user = await currentUser(req);
    const all = (ok(await db.from('packages').select('id,kind,name,description,minutes,price_cents,returning_only').eq('active', true).order('sort')) ?? []) as any[];
    if (!user) { res.json({ user: null, packages: all.filter((p) => !p.returning_only) }); return; }
    const returning = await isReturning(user.id);
    const packages = all.filter((p) => !p.returning_only || returning);
    const [consultations, transactions, sessions] = await Promise.all([
      db.from('consultations').select('id,service,amount,status,message,response,created_at,submitted_at,answered_at,stripe_session_id')
        .eq('user_id', user.id).order('created_at', { ascending: false }).limit(100),
      db.from('transactions').select('id,kind,package_id,amount_cents,seconds_delta,created_at,updated_at')
        .eq('user_id', user.id).order('created_at', { ascending: false }).limit(200),
      db.from('chat_rooms').select('id,name,state,used_seconds,created_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100),
    ]);
    res.json({
      user: publicUser(user),
      packages,
      returning,
      consultations: (ok(consultations) ?? []).map((c: any) => ({ ...c, form_url: c.status === 'paid' ? `/form?session_id=${encodeURIComponent(c.stripe_session_id)}` : null, stripe_session_id: undefined })),
      transactions: ok(transactions),
      chat_sessions: ok(sessions),
      // L'offre de bienvenue reste tant que le pack de 5 minutes n'a pas été acheté, même après un pack de 10 ou 20 minutes.
      welcome_offer: !(ok(transactions) ?? []).some((t: any) => t.kind === 'purchase' && String(t.package_id ?? '').startsWith('minutes_')),
    });
  }));

  router.post('/profile', wrap(async (req, res) => {
    const user = await requireUser(req, res); if (!user) return;
    const name = String(req.body.name ?? '').trim();
    if (!name || name.length > 80) { res.status(400).json({ error: 'Indiquez votre prénom (80 caractères maximum).' }); return; }
    const patch: Record<string, unknown> = { name, updated_at: new Date().toISOString() };
    if (typeof req.body.marketing_opt_in === 'boolean') patch.marketing_opt_in = req.body.marketing_opt_in;
    const updated = ok(await db.from('users').update(patch).eq('id', user.id).select(USER_COLS).single()) as AccountUser;
    res.json({ user: publicUser(updated) });
  }));

  router.post('/password', limiter(10), wrap(async (req, res) => {
    const user = await requireUser(req, res); if (!user) return;
    const current = String(req.body.current ?? '');
    const next = String(req.body.password ?? '');
    if (!(await verifyPassword(current, user.password_hash))) { res.status(400).json({ error: 'Mot de passe actuel incorrect.' }); return; }
    if (next.length < 8 || next.length > 200) { res.status(400).json({ error: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' }); return; }
    const updated = ok(await db.from('users').update({ password_hash: await hashPassword(next), updated_at: new Date().toISOString() })
      .eq('id', user.id).select(USER_COLS).single()) as AccountUser;
    setSession(res, updated); // les autres sessions sont invalidées (empreinte du mot de passe)
    res.json({ success: true });
  }));

  /* ── Retrouver ses consultations passées sans compte ── */
  router.post('/claim-request', limiter(3, 60), wrap(async (req, res) => {
    const user = await requireUser(req, res); if (!user) return;
    // Réponse identique dans tous les cas : on ne révèle pas si l'adresse a un historique.
    if (await unclaimedCount(user.email)) {
      await sendMail(user.email, 'Retrouvez vos consultations ✦', emailLayout('Vos consultations passées',
        `<p>Bonjour ${esc(user.name)},</p><p>Confirmez que cette adresse est bien la vôtre : vos consultations passées avec Aura seront ajoutées à votre espace, avec ses réponses.</p>
         <p style="color:#8a7178;font-size:13px">Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.</p>`,
        { label: 'Ajouter mes consultations', url: `${appUrl}/compte?reclamer=${claimToken(user.email, 7)}` }));
    }
    res.json({ success: true, message: 'Si des consultations existent pour votre adresse, un e-mail de confirmation vient de partir.' });
  }));

  router.post('/claim', limiter(20), wrap(async (req, res) => {
    const user = await requireUser(req, res); if (!user) return;
    const email = readClaimToken(String(req.body.token ?? ''));
    if (!email) { res.status(400).json({ error: 'Ce lien a expiré. Demandez-en un nouveau depuis votre espace.' }); return; }
    res.json({ claimed: await claimConsultations(user.id, email) });
  }));

  /** Adresse contenue dans un lien de rattachement valide (pour pré-remplir l'inscription). */
  router.get('/claim-email', wrap(async (req, res) => {
    res.json({ email: readClaimToken(String(req.query.token ?? '')) });
  }));

  /* ── Conversation de chat (lecture seule, depuis le journal) ── */
  // Les clients n'ont plus accès au contenu de leurs conversations de chat.

  /* ── Achat (Stripe Checkout) ── */
  async function createCheckout(user: AccountUser, packageId: string, opts: { roomId?: string; successUrl?: string } = {}): Promise<string> {
    const pk = ok(await db.from('packages').select('*').eq('id', packageId).eq('active', true).maybeSingle()) as any;
    if (!pk) throw Object.assign(new Error('Offre indisponible.'), { status: 400 });
    if (pk.returning_only && !(await isReturning(user.id))) throw Object.assign(new Error('Cette offre est réservée aux clients ayant déjà reçu une guidance.'), { status: 400 });
    // Après paiement, retour à l'espace : une consultation achetée y attend la cliente, qui l'utilise quand elle veut.
    const success = opts.successUrl ?? `${appUrl}/compte?paiement={CHECKOUT_SESSION_ID}`;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_email: user.email,
      client_reference_id: user.id,
      line_items: [{ price_data: { currency: 'eur', unit_amount: pk.price_cents, product_data: { name: pk.kind === 'minutes' ? `${pk.name} de chat avec Aura` : pk.name } }, quantity: 1 }],
      // `service` garde le nom de la prestation : le parcours /form existant s'en sert.
      metadata: { flow: 'account', user_id: user.id, package_id: pk.id, service: pk.kind === 'one_shot' ? pk.service : 'account_minutes', ...(opts.roomId ? { room_id: opts.roomId } : {}) },
      success_url: success,
      cancel_url: `${appUrl}/compte`,
    });
    return session.url!;
  }

  router.post('/checkout', limiter(10, 5), wrap(async (req, res) => {
    const user = await requireUser(req, res); if (!user) return;
    try {
      res.json({ url: await createCheckout(user, String(req.body.package_id ?? '')) });
    } catch (err: any) {
      if (err.status === 400) { res.status(400).json({ error: err.message }); return; }
      throw err;
    }
  }));

  /* ── Crédit après paiement (webhook + retour de paiement) ── */
  const WELCOME_SECONDS = 180;
  const isMinutesPack = (id: string) => id.startsWith('minutes_');
  async function fulfill(session: Stripe.Checkout.Session): Promise<{ inserted: boolean; kind?: string } | null> {
    if (session.metadata?.flow !== 'account' || session.payment_status !== 'paid') return null;
    const userId = session.metadata.user_id;
    const packageId = session.metadata.package_id;
    if (!userId || !packageId || session.currency !== 'eur' || typeof session.amount_total !== 'number') throw new Error('Paiement compte incohérent');
    const result = ok(await db.rpc('account_purchase', {
      p_session: session.id, p_user: userId, p_package: packageId, p_amount: session.amount_total,
      p_email: session.customer_details?.email ?? null,
    })) as { inserted: boolean; kind: string; balance_seconds?: number };
    // Offre de bienvenue : premier achat de minutes de chat → +3 minutes (une seule fois par compte).
    let welcome = false;
    if (result.inserted && isMinutesPack(packageId)) {
      const { count } = await db.from('transactions').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('kind', 'purchase').like('package_id', 'minutes_%');
      if ((count ?? 0) === 1) {
        const ins = await db.from('transactions').insert({ user_id: userId, kind: 'adjustment', seconds_delta: WELCOME_SECONDS, stripe_session_id: 'bienvenue:' + userId });
        if (!ins.error) {
          const { data: u } = await db.from('users').select('balance_seconds').eq('id', userId).single();
          await db.from('users').update({ balance_seconds: (u?.balance_seconds ?? 0) + WELCOME_SECONDS, updated_at: new Date().toISOString() }).eq('id', userId);
          welcome = true;
        }
      }
    }
    if (result.inserted) {
      const [{ data: user }, { data: pk }] = await Promise.all([
        db.from('users').select('email,name,balance_seconds').eq('id', userId).single(),
        db.from('packages').select('name,kind,minutes').eq('id', packageId).single(),
      ]);
      if (user && pk) {
        const isMinutes = pk.kind === 'minutes';
        // Achat de tchat : alerte bien visible, la cliente va demander une consultation dans la minute.
        const subject = isMinutes ? `🔔 Tchat payé ${euros(session.amount_total!)} : ${user.name} va vous écrire` : `Paiement ${euros(session.amount_total!)} : ${pk.name}`;
        void notifyAdmins({ db, resend, from: emailFrom }, subject,
          alertHtml(isMinutes ? `${user.name} vient de payer le tchat` : 'Paiement · consultation', [['Offre', isMinutes ? `${pk.name} de chat` : pk.name], ['Montant', euros(session.amount_total!)],
            ['Cliente', user.name], ['E-mail', user.email], ['Offre de bienvenue', welcome ? '+3 minutes offertes' : ''],
            ['Solde de temps', isMinutes && typeof user.balance_seconds === 'number' ? `${Math.floor(user.balance_seconds / 60)} min` : '']], appUrl,
            isMinutes ? { path: '/chat-admin', label: '→ Ouvrir la console du tchat' } : undefined));
        await sendMail(user.email, isMinutes ? `Vos ${pk.minutes} minutes sont créditées ✦` : `Confirmation : ${pk.name} ✦`, emailLayout('Merci pour votre achat',
          `<p>Bonjour ${esc(user.name)},</p>
           <table role="presentation" style="width:100%;border-collapse:collapse;margin:12px 0">
             <tr><td style="padding:6px 0;color:#8a7178">Offre</td><td style="text-align:right">${esc(isMinutes ? `${pk.name} de chat` : pk.name)}</td></tr>
             <tr><td style="padding:6px 0;color:#8a7178">Montant</td><td style="text-align:right">${euros(session.amount_total!)}</td></tr>
             ${welcome ? `<tr><td style="padding:6px 0;color:#8a7178">Offre de bienvenue</td><td style="text-align:right"><strong>+3 minutes offertes</strong></td></tr>` : ''}
             ${isMinutes ? `<tr><td style="padding:6px 0;color:#8a7178">Nouveau solde</td><td style="text-align:right"><strong>${formatDuration(user.balance_seconds)}</strong></td></tr>` : ''}
           </table>
           <p>${isMinutes ? 'Vos minutes sont disponibles dès maintenant pour un chat avec Aura. Le temps est décompté à la seconde, uniquement pendant l\'échange.' : 'Votre consultation vous attend dans votre espace client. Écrivez votre question maintenant ou plus tard, quand vous le souhaitez : Aura vous répondra par e-mail.'}</p>`,
          { label: isMinutes ? 'Voir mon solde' : 'Mon espace client', url: `${appUrl}/compte` }));
      }
    }
    return result;
  }

  /** Ce paiement est-il le premier achat de minutes, celui qui a déclenché le cadeau de bienvenue ? (fenêtre « cadeau ») */
  async function welcomeFor(userId: string, sessionId: string): Promise<boolean> {
    const { data: gift } = await db.from('transactions').select('id').eq('user_id', userId).eq('stripe_session_id', 'bienvenue:' + userId).maybeSingle();
    if (!gift) return false;
    const { data: first } = await db.from('transactions').select('stripe_session_id').eq('user_id', userId).eq('kind', 'purchase').like('package_id', 'minutes_%').order('created_at', { ascending: true }).limit(1).maybeSingle();
    return first?.stripe_session_id === sessionId;
  }

  router.post('/confirm', wrap(async (req, res) => {
    const user = await requireUser(req, res); if (!user) return;
    const id = String(req.body.session_id ?? '');
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) { res.status(400).json({ error: 'Paiement invalide.' }); return; }
    const session = await stripe.checkout.sessions.retrieve(id);
    if (session.metadata?.user_id !== user.id) { res.status(404).json({ error: 'Paiement introuvable.' }); return; }
    await fulfill(session);
    res.json({ paid: session.payment_status === 'paid', consultation: session.metadata?.service !== 'account_minutes', welcome: await welcomeFor(user.id, session.id) });
  }));

  /* ── Désinscription en un clic (lien dans chaque e-mail de relance) ── */
  router.get('/unsubscribe', wrap(async (req, res) => {
    const id = String(req.query.u ?? ''), t = String(req.query.t ?? '');
    const expected = /^[0-9a-f-]{36}$/i.test(id) ? unsubscribeToken(id) : '';
    if (!expected || t.length !== expected.length || !timingSafeEqual(Buffer.from(t), Buffer.from(expected))) { res.redirect('/compte'); return; }
    await db.from('users').update({ marketing_opt_in: false }).eq('id', id);
    res.redirect('/compte?desabonne=1');
  }));

  /* ── Relance unique ~7 jours après une réponse, uniquement avec consentement ── */
  async function sendFollowUps(): Promise<void> {
    const now = Date.now();
    const { data } = await db.from('consultations').select('id,service,user_id,answered_at')
      .eq('status', 'answered').not('user_id', 'is', null).is('followup_sent_at', null)
      .lt('answered_at', new Date(now - 7 * 86400000).toISOString()).gt('answered_at', new Date(now - 30 * 86400000).toISOString()).limit(50);
    for (const c of data ?? []) {
      // Réservation atomique : une seule instance envoie la relance.
      const { data: claimed } = await db.from('consultations').update({ followup_sent_at: new Date().toISOString() }).eq('id', c.id).is('followup_sent_at', null).select('id');
      if (!claimed?.length) continue;
      const { data: user } = await db.from('users').select('id,email,name,marketing_opt_in').eq('id', c.user_id).single();
      if (!user?.marketing_opt_in) continue;
      await sendMail(user.email, 'Comment les choses ont-elles évolué ? ✦', emailLayout(`Bonjour ${user.name}`,
        `<p>Il y a quelques jours, Aura vous a répondu pour votre ${esc(c.service)}. Si la situation a évolué ou si une nouvelle question vous occupe, elle est là.</p>
         <p>Pour vous remercier de votre fidélité, votre prochaine <strong>Consultation Ressenti est à 5 €</strong> au lieu de 8 €.</p>`,
        { label: 'Poser ma nouvelle question', url: `${appUrl}/compte` }).replace('Cet e-mail concerne votre compte client.',
        `Vous recevez cet e-mail car vous avez accepté les nouvelles d’Aura Intuitive. <a href="${unsubscribeUrl(user.id)}" style="color:#8a7178">Se désinscrire</a>`));
    }
  }
  function startRetentionJobs(): void {
    const run = () => { sendFollowUps().catch((e) => console.error('Relances:', e.message)); };
    setTimeout(run, 60000).unref();
    setInterval(run, 3600000).unref();
  }

  /* ── Consultations disponibles sans compte (offertes ou réglées, question pas encore écrite) ──
     Page personnelle par lien signé, sans date d'expiration : la consultation s'utilise quand elle veut.
     Format : base64url(email).signature */
  const GIFT_SERVICES = ['Consultation Ressenti', 'Réponse Oui / Non'] as const;
  type GiftService = typeof GIFT_SERVICES[number];
  function walletToken(email: string): string {
    const e = Buffer.from(email.trim().toLowerCase()).toString('base64url');
    return `${e}.${sign(`wallet.${e}`).slice(0, 40)}`;
  }
  function readWalletToken(token: string): string | null {
    const [e, sig, extra] = token.split('.');
    if (!e || !sig || extra !== undefined) return null;
    const expected = sign(`wallet.${e}`).slice(0, 40);
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const email = Buffer.from(e, 'base64url').toString('utf8');
    return EMAIL_RE.test(email) ? email : null;
  }
  const walletUrl = (email: string) => `${appUrl}/mes-consultations?t=${walletToken(email)}`;

  /** Consultations réglées ou offertes dont la question n'est pas encore écrite, pour cette adresse. */
  async function availableFor(email: string) {
    const rows = new Map<string, any>();
    for (const col of ['email', 'customer_email']) {
      for (const r of (ok(await db.from('consultations').select('id,service,amount,created_at,stripe_session_id')
        .eq('status', 'paid').ilike(col, likeExact(email.trim()))) ?? []) as any[]) rows.set(r.id, r);
    }
    return [...rows.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map((r) => ({
      service: r.service as string, gift: String(r.stripe_session_id).startsWith('cadeau_'), created_at: r.created_at as string,
      form_url: `/form?session_id=${encodeURIComponent(r.stripe_session_id)}`,
    }));
  }

  /** Offre des consultations : elles attendent sa question (statut « paid », 0 €), dans son espace si elle a un compte. */
  async function createGifts(email: string, service: GiftService, count: number): Promise<{ created: number; url: string }> {
    const addr = email.trim().toLowerCase();
    if (!EMAIL_RE.test(addr)) throw Object.assign(new Error('Adresse e-mail invalide.'), { status: 400 });
    if (!GIFT_SERVICES.includes(service)) throw Object.assign(new Error('Offre inconnue.'), { status: 400 });
    if (!Number.isInteger(count) || count < 1 || count > 5) throw Object.assign(new Error('Entre 1 et 5 consultations.'), { status: 400 });
    const { data: user } = await db.from('users').select('id').eq('email', addr).maybeSingle();
    ok(await db.from('consultations').insert(Array.from({ length: count }, () => ({
      stripe_session_id: 'cadeau_' + randomBytes(18).toString('base64url'), // non devinable : c'est aussi le lien du formulaire
      service, amount: 0, status: 'paid', customer_email: addr, user_id: user?.id ?? null,
    }))));
    return { created: count, url: walletUrl(addr) };
  }

  /** À l'inscription : seules les consultations OFFERTES à cette adresse rejoignent le compte (rien de privé). Les
   *  consultations passées, avec les réponses d'Aura, restent rattachées par le lien envoyé à l'adresse (preuve qu'elle est à elle). */
  async function attachGifts(userId: string, email: string): Promise<number> {
    let total = 0;
    for (const col of ['email', 'customer_email']) {
      const rows = ok(await db.from('consultations').update({ user_id: userId }).is('user_id', null).eq('status', 'paid')
        .like('stripe_session_id', 'cadeau\\_%').ilike(col, likeExact(email)).select('id')) as any[];
      total += rows?.length ?? 0;
    }
    return total;
  }

  function giftEmail(name: string, service: GiftService, count: number, url: string, note = ''): { subject: string; html: string } {
    const value = service === 'Consultation Ressenti' ? '8 €' : '1 €';
    const what = count === 1 ? `une <strong>${esc(service)}</strong>` : `<strong>${count} ${esc(service === 'Consultation Ressenti' ? 'Consultations Ressenti' : 'Réponses Oui / Non')}</strong>`;
    const html = emailLayout('Un cadeau d’Aura pour vous ✦',
      `<p>Bonjour ${esc(name || '')},</p>
       ${note ? `<p>${esc(note).replace(/\n/g, '<br>')}</p>` : ''}
       <p>Aura vous offre ${what} (valeur ${value}${count > 1 ? ' chacune' : ''}).</p>
       <p>${count > 1 ? 'Elles vous attendent' : 'Elle vous attend'} sur votre page personnelle : vous pourrez écrire votre question quand vous le souhaitez, aujourd’hui ou plus tard. Aura vous répondra par e-mail.</p>
       <p style="color:#8a7178;font-size:13px">Gardez cet e-mail : le bouton ci-dessous vous ramène à vos consultations disponibles.</p>`,
      { label: 'Voir mes consultations offertes', url }).replace('Cet e-mail concerne votre compte client.', 'Cet e-mail fait suite à vos consultations avec Aura Intuitive.');
    return { subject: count > 1 ? `Aura vous offre ${count} consultations ✦` : 'Aura vous offre une consultation ✦', html };
  }
  async function sendGiftEmail(email: string, name: string, service: GiftService, count: number, note = ''): Promise<void> {
    const { subject, html } = giftEmail(name, service, count, walletUrl(email), note);
    const { error } = await resend.emails.send({ from: emailFrom, to: email.trim(), subject, html });
    if (error) throw new Error('Envoi de l’e-mail refusé par le service.');
  }

  router.get('/mes-consultations', limiter(30), wrap(async (req, res) => {
    const email = readWalletToken(String(req.query.t ?? ''));
    if (!email) { res.status(400).json({ error: 'Ce lien n’est pas valide. Utilisez le bouton de l’e-mail reçu.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ available: await availableFor(email) });
  }));

  router.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Compte:', err.message);
    res.status(500).json({ error: 'Une erreur est survenue. Réessayez dans un instant.' });
  });

  return { router, currentUser, fulfill, welcomeFor, createCheckout, startRetentionJobs, claimToken, createGifts, giftEmail, sendGiftEmail, walletUrl, availableFor };
}

export type AccountModule = ReturnType<typeof installAccount>;
