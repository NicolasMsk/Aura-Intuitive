import { Router, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import type { Resend } from 'resend';
import type { AccountModule } from './account';

export const CALL_PRICE_CENTS = 7000;
// SOS Aura: one booking flow, two formulas. The amount paid tells which one the call is.
export const CALL_OFFERS = {
  ecoute: { cents: 3000, name: 'SOS Aura Copine', description: '30 minutes au téléphone avec Aura, comme avec une amie : elle vous écoute, vous conseille et vous aide à y voir plus clair, sans voyance. Aura vous appelle en numéro masqué.' },
  voyance: { cents: 7000, name: 'SOS Aura Voyante', description: '30 minutes au téléphone avec Aura et ses dons : tirage de cartes, ressentis et prédictions pour éclairer votre chemin. Aura vous appelle en numéro masqué.' },
} as const;
export type CallOffer = keyof typeof CALL_OFFERS;
export const callOfferFor = (cents: unknown): CallOffer | null => cents === 3000 ? 'ecoute' : cents === 7000 ? 'voyance' : null;
export const CALL_DURATION_MINUTES = 30;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const SESSION = /^cs_[A-Za-z0-9_]+$/;
export function normalizeCallPhone(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40 || !/^[+\d\s().-]+$/.test(value)) return null;
  let phone = value.replace(/[\s().-]/g, '');
  if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  if (/^0[1-9]\d{8}$/.test(phone)) phone = '+33' + phone.slice(1);
  if (/^\+330[1-9]\d{8}$/.test(phone)) phone = '+33' + phone.slice(4);
  if (phone.startsWith('+33') && !/^\+33[1-9]\d{8}$/.test(phone)) return null;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

export function installCalls({ db, stripe, account, appUrl, resend, emailFrom, notifyEmail }: {
  db: SupabaseClient; stripe: Stripe; account: AccountModule; appUrl: string;
  resend: Resend; emailFrom: string; notifyEmail?: string;
}) {
  const router = Router();
  const check = (r: { data: any; error: any }) => {
    if (r.error) throw fail('Le planning est momentanément indisponible. Réessayez dans un instant.', 503);
    return r.data;
  };
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.get('origin') && req.get('origin') !== new URL(appUrl).origin) { res.status(403).json({ error: 'Origine refusée.' }); return; }
    next();
  });
  router.use(rateLimit({ windowMs: 60000, limit: 90, standardHeaders: true, legacyHeaders: false }));
  const settings = async () => check(await db.from('aura_call_settings').select('enabled').eq('id', true).single());
  // No booking for the same day (Paris time): the planning starts the next day.
  const parisDay = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
  // Aura never takes two calls in a row: the 30 minutes before and after a booked call are closed.
  async function bookedStarts(): Promise<number[]> {
    const ids = ((check(await db.from('aura_call_bookings').select('slot_id').eq('status', 'booked')) ?? []) as { slot_id: string }[]).map(b => b.slot_id);
    if (!ids.length) return [];
    return ((check(await db.from('aura_call_slots').select('starts_at').in('id', ids)) ?? []) as { starts_at: string | Date }[]).map(s => new Date(s.starts_at).getTime());
  }
  const nextToBooked = (start: string | Date, booked: number[]) => booked.some(t => Math.abs(t - new Date(start).getTime()) === 30 * 60000);
  // The planning only ever shows the next two weeks (Paris days), never further.
  const lastDay = () => parisDay(new Date(Date.now() + 14 * 86400000));
  async function freeSlots() {
    const today = parisDay(new Date()), last = lastDay();
    const booked = await bookedStarts();
    return ((check(await db.rpc('aura_call_available_slots')) ?? []) as { id: string; starts_at: string }[]).filter(s => parisDay(s.starts_at) > today && parisDay(s.starts_at) <= last && !nextToBooked(s.starts_at, booked));
  }
  // The 30 € formula is sold only once the database accepts it (migration 20261217_sos_aura_offers.sql).
  async function sellable(): Promise<CallOffer[]> {
    const r = await db.rpc('aura_call_offer_amounts');
    if (r.error || !Array.isArray(r.data)) return ['voyance'];
    return (Object.keys(CALL_OFFERS) as CallOffer[]).filter(k => r.data.includes(CALL_OFFERS[k].cents));
  }
  async function ownPurchases(userId: string) {
    return check(await db.rpc('aura_call_customer_snapshot', { p_user: userId }));
  }
  router.get('/offer', wrap(async (_req, res) => {
    const config = await settings();
    const slots = config.enabled ? await freeSlots() : [];
    const offers = (await sellable()).map(id => ({ id, price_cents: CALL_OFFERS[id].cents, name: CALL_OFFERS[id].name }));
    res.json({ enabled: config.enabled, price_cents: CALL_PRICE_CENTS, offers, duration_minutes: CALL_DURATION_MINUTES, timezone: 'Europe/Paris', slots });
  }));
  // All personal endpoints require the existing signed customer session.
  router.use(async (req, res, next) => {
    if (req.path.startsWith('/admin')) { if (!req.session?.admin) { res.status(401).json({ error: 'Connectez-vous à l’administration.' }); return; } next(); return; }
    try { if (!await account.currentUser(req)) { res.status(401).json({ error: 'Connectez-vous à votre compte.', login: true }); return; } next(); } catch (e) { next(e); }
  });
  router.get('/me', wrap(async (req, res) => {
    const user = (await account.currentUser(req))!;
    res.json({ user: { name: user.name }, ...await ownPurchases(user.id) });
  }));
  router.post('/checkout', wrap(async (req, res) => {
    const user = (await account.currentUser(req))!;
    if (req.body.accept_terms !== true) throw fail('Acceptez les conditions de vente pour régler cet appel.');
    if (!UUID.test(String(req.body.request_id ?? ''))) throw fail('Veuillez réessayer depuis la page de réservation.');
    const kind = (req.body.offer === undefined ? 'voyance' : String(req.body.offer)) as CallOffer;
    if (!Object.prototype.hasOwnProperty.call(CALL_OFFERS, kind)) throw fail('Choisissez votre formule SOS Aura.');
    if (!(await sellable()).includes(kind)) throw fail('Cette formule n’est pas encore disponible. Le paiement n’a pas été lancé.', 409);
    const offer = CALL_OFFERS[kind];
    const slotId = req.body.slot_id === undefined ? '' : String(req.body.slot_id);
    if (slotId && !UUID.test(slotId)) throw fail('Choisissez un créneau dans le planning.');
    const free = (await settings()).enabled ? await freeSlots() : [];
    if (!free.length) throw fail('Aucun créneau disponible actuellement. Le paiement n’a pas été lancé.', 409);
    // The customer picks the time before paying: refuse to open the payment if that time was just taken.
    if (slotId && !free.some((s: { id: string }) => s.id === slotId)) throw fail('Ce créneau vient d’être réservé. Choisissez-en un autre dans le planning : vous n’avez pas été débitée.', 409);
    if ((await ownPurchases(user.id)).available.length) throw fail('Vous avez déjà un appel réglé. Choisissez son créneau avant un nouvel achat.', 409);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment', customer_email: user.email, client_reference_id: user.id,
      line_items: [{ price_data: { currency: 'eur', unit_amount: offer.cents, product_data: { name: offer.name + ' · 30 minutes', description: offer.description } }, quantity: 1 }],
      metadata: { flow: 'aura_call', offer: kind, user_id: user.id, duration_minutes: '30', terms_version: '2026-12-14', ...(slotId ? { slot_id: slotId } : {}) },
      success_url: appUrl + '/appel?paiement={CHECKOUT_SESSION_ID}', cancel_url: appUrl + '/appel?annule=1',
    }, { idempotencyKey: `aura-call:${user.id}:${req.body.request_id}:${kind}:${slotId}` });
    res.json({ url: session.url });
  }));
  async function fulfill(session: Stripe.Checkout.Session) {
    if (session.metadata?.flow !== 'aura_call' || session.payment_status !== 'paid') return null;
    if (session.mode !== 'payment' || session.currency !== 'eur' || !callOfferFor(session.amount_total) || (session.metadata.offer ?? 'voyance') !== callOfferFor(session.amount_total) || session.metadata.duration_minutes !== '30' || !UUID.test(session.metadata.user_id ?? '') || !SESSION.test(session.id)) throw fail('Paiement appel incohérent.');
    const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    if (!intent || !/^pi_[A-Za-z0-9]+$/.test(intent)) throw fail('Référence de paiement manquante.');
    return check(await db.rpc('aura_call_purchase', { p_session: session.id, p_user: session.metadata.user_id, p_amount: session.amount_total, p_intent: intent }));
  }
  async function refund(charge: Stripe.Charge) {
    if (!charge.refunded || charge.amount_refunded !== charge.amount) return;
    const intent = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    if (intent) check(await db.rpc('aura_call_refund', { p_intent: intent }));
  }
  router.post('/confirm', wrap(async (req, res) => {
    const user = (await account.currentUser(req))!;
    if (!SESSION.test(String(req.body.session_id ?? ''))) throw fail('Paiement invalide.');
    const session = await stripe.checkout.sessions.retrieve(req.body.session_id);
    if (session.metadata?.flow !== 'aura_call' || session.metadata.user_id !== user.id) throw fail('Paiement introuvable.', 404);
    const outcome = await fulfill(session);
    res.json({ paid: session.payment_status === 'paid', refunded: outcome?.status === 'refunded' });
  }));
  router.post('/book', wrap(async (req, res) => {
    const user = (await account.currentUser(req))!;
    const phone = normalizeCallPhone(req.body.phone);
    if (!phone || !UUID.test(req.body.purchase_id ?? '') || !UUID.test(req.body.slot_id ?? '')) throw fail('Choisissez un créneau et indiquez un numéro valide, avec indicatif international hors France.');
    if (req.body.accept_masked !== true) throw fail('Confirmez que vous pourrez recevoir un appel en numéro masqué.');
    const { data: slot } = await db.from('aura_call_slots').select('starts_at').eq('id', req.body.slot_id).maybeSingle();
    if (!slot || parisDay(slot.starts_at) <= parisDay(new Date()) || parisDay(slot.starts_at) > lastDay()) throw fail('Les appels se réservent de la veille à deux semaines à l’avance. Choisissez un autre jour dans le planning.', 409);
    if (nextToBooked(slot.starts_at, await bookedStarts())) throw fail('Ce créneau n’est plus disponible. Choisissez-en un autre dans le planning.', 409);
    const result = await db.rpc('aura_call_book', { p_user: user.id, p_purchase: req.body.purchase_id, p_slot: req.body.slot_id, p_phone: phone, p_early_execution: req.body.early_execution === true });
    if (result.error) throw fail('Ce créneau ou cet appel n’est plus disponible. Actualisez le planning ; si votre appel est encore disponible, vous pourrez choisir un autre créneau.', 409);
    res.json({ booking: result.data });
    void deliverMail().catch(() => console.error('Notifications appels : tentative reportée.'));
  }));

  router.get('/admin', wrap(async (_req, res) => {
    res.json(check(await db.rpc('aura_call_admin_snapshot')));
  }));
  router.post('/admin/settings', wrap(async (req, res) => {
    if (typeof req.body.enabled !== 'boolean') throw fail('Statut invalide.');
    check(await db.rpc('aura_call_settings_set', { p_enabled: req.body.enabled }));
    res.json({ success: true });
  }));
  router.post('/admin/slots', wrap(async (req, res) => {
    const start = typeof req.body.starts_at === 'string' ? Date.parse(req.body.starts_at) : NaN;
    if (!Number.isFinite(start) || !/(Z|[+-]\d{2}:\d{2})$/.test(req.body.starts_at) || !Number.isInteger(req.body.count) || req.body.count < 1 || req.body.count > 16) throw fail('Indiquez une date future et de 1 à 16 créneaux.');
    const result = await db.rpc('aura_call_slot_add', { p_start: new Date(start).toISOString(), p_count: req.body.count });
    if (result.error) throw fail('Horaires déjà utilisés ou invalides. Choisissez une date entre une heure et un an à l’avance.', 409);
    res.json(result.data);
  }));
  router.post('/admin/slots/:id', wrap(async (req, res) => {
    if (!UUID.test(String(req.params.id)) || typeof req.body.available !== 'boolean') throw fail('Créneau invalide.');
    const result = await db.rpc('aura_call_slot_set', { p_slot: req.params.id, p_available: req.body.available });
    if (result.error) throw fail('Impossible de modifier ce créneau : il est réservé ou passé.', 409);
    res.json(result.data);
  }));
  router.post('/admin/bookings/:id', wrap(async (req, res) => {
    if (!UUID.test(String(req.params.id)) || !['completed', 'cancelled'].includes(req.body.status)) throw fail('Rendez-vous invalide.');
    const result = await db.rpc('aura_call_booking_set', { p_booking: req.params.id, p_status: req.body.status });
    if (result.error) throw fail('Ce rendez-vous ne peut pas être modifié dans son état actuel.', 409);
    res.json(result.data); void deliverMail().catch(() => console.error('Notifications appels : tentative reportée.'));
  }));
  router.post('/admin/retry-emails', wrap(async (_req, res) => {
    check(await db.from('aura_call_mail').update({ state: 'queued', attempts: 0, next_attempt_at: new Date().toISOString() }).eq('state', 'failed'));
    res.json({ success: true }); void deliverMail().catch(() => console.error('Notifications appels : tentative reportée.'));
  }));
  router.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (!err.status) console.error('Planning appels : erreur technique.');
    res.status(err.status || 503).json({ error: err.status ? err.message : 'Le planning est momentanément indisponible. Réessayez dans un instant.' });
  });

  let delivery: Promise<void> | undefined;
  function deliverMail(): Promise<void> {
    return delivery ??= drainMail().finally(() => { delivery = undefined; });
  }
  async function drainMail() {
      for (let n = 0; n < 10; n++) {
        const claimed = await db.rpc('aura_call_mail_claim');
        if (claimed.error || !claimed.data) break;
        const task = claimed.data;
        const { data: purchase } = await db.from('aura_call_purchases').select('id,user_id,status,amount_cents').eq('id', task.purchase_id).single();
        if (task.kind === 'purchase' && purchase?.status === 'refunded') {
          await db.rpc('aura_call_mail_finish', { p_id: task.id, p_token: task.lease_token, p_success: true }); continue;
        }
        const { data: user } = await db.from('users').select('name,email').eq('id', purchase?.user_id ?? '').single();
        let success = false;
        try {
          if (!user) throw new Error('recipient_missing');
          const label = task.kind === 'purchase' ? 'Votre appel est réglé' : task.kind === 'booking' ? 'Votre rendez-vous avec Aura est confirmé' : 'Votre rendez-vous avec Aura est annulé';
          const offer = CALL_OFFERS[callOfferFor(purchase?.amount_cents) ?? 'voyance'];
          const formula = `<p>Formule : <strong>${esc(offer.name)}</strong> (${offer.cents / 100} €).</p>`;
          let details = `<p>Votre appel de 30 minutes « ${esc(offer.name)} » à ${offer.cents / 100} € est réglé. Choisissez maintenant votre créneau dans votre espace.</p>`;
          if (task.booking_id) {
            const { data: b } = await db.from('aura_call_bookings').select('phone,slot_id,status,early_execution_consent_at').eq('id', task.booking_id).single();
            if (task.kind === 'booking' && b?.status !== 'booked') {
              await db.rpc('aura_call_mail_finish', { p_id: task.id, p_token: task.lease_token, p_success: true });
              continue;
            }
            const { data: s } = await db.from('aura_call_slots').select('starts_at,ends_at').eq('id', b?.slot_id ?? '').single();
            if (!s || !b) throw new Error('booking_missing');
            const date = new Date(s.starts_at).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'full', timeStyle: 'short' });
            details = task.kind === 'booking' ? `<p>Votre appel de 30 minutes avec Aura est réservé pour le <strong>${esc(date)} (heure de Paris)</strong>, au ${esc(b.phone)}.</p><p>Aura vous appellera en numéro masqué. Vérifiez que votre téléphone accepte les appels masqués.</p>` : `<p>Votre rendez-vous du ${esc(date)} (heure de Paris) a été annulé.</p>${purchase?.status === 'refunded' ? '<p>Votre appel a été remboursé.</p>' : '<p>Si vous n’avez pas déjà choisi une nouvelle date, retrouvez votre appel dans votre espace pour réserver un nouveau créneau sans repayer.</p>'}`;
            details = formula + details;
            if (task.kind === 'booking' && b.early_execution_consent_at) details += '<p>Vous avez expressément demandé cet appel à la date choisie. Si cette date précède la fin du délai de rétractation, vous avez reconnu perdre ce droit une fois l’appel entièrement effectué.</p>';
          }
          const recipients = task.audience === 'aura' ? notifyEmail : user.email;
          if (!recipients) { success = true; }
          else {
            const { error } = await resend.emails.send({ from: emailFrom, to: recipients, subject: label + ' · Aura Intuitive', html: `<div style="font:16px/1.6 Arial,sans-serif;color:#39272b"><h1>${esc(label)}</h1><p>${task.audience === 'aura' ? 'Cliente : ' : 'Bonjour '}${esc(user.name)}</p>${details}<p><a href="${esc(appUrl + (task.audience === 'aura' ? '/appels-admin' : '/appel'))}">${task.audience === 'aura' ? 'Ouvrir mon planning' : 'Mon appel avec Aura'}</a></p></div>` }, { idempotencyKey: 'aura-call-mail-' + task.id });
            success = !error;
          }
        } catch { success = false; }
        await db.rpc('aura_call_mail_finish', { p_id: task.id, p_token: task.lease_token, p_success: success });
      }
  }
  function startNotifications() {
    const run = () => { void deliverMail().catch(() => console.error('Notifications appels : tentative reportée.')); };
    setTimeout(run, 5000).unref(); setInterval(run, 60000).unref();
  }
  return { router, fulfill, refund, startNotifications, deliverNotifications: deliverMail };
}
