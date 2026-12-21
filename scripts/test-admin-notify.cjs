/* Alertes admin (paiements, inscriptions) : node scripts/test-admin-notify.cjs (après npx tsc) */
const assert = require('node:assert/strict');
const n = require('../dist/admin-notify');

assert.deepEqual(n.parseRecipients(' A@x.fr, b@y.com ,pasunmail, a@x.fr'), ['a@x.fr', 'b@y.com']);
assert.deepEqual(n.parseRecipients(['c@z.fr', 12, null]), ['c@z.fr']);
assert.deepEqual(n.parseRecipients(undefined), []);
assert.equal(n.euros(400), '4 €');
assert.equal(n.euros(1250), '12,50 €');
const html = n.alertHtml('Paiement', [['Cliente', '<b>Léa</b>'], ['Vide', ''], ['Montant', '5 €']], 'https://x.fr');
assert.ok(html.includes('&lt;b&gt;Léa&lt;/b&gt;') && !html.includes('<b>Léa'), 'les valeurs sont échappées');
assert.ok(!html.includes('Vide'), 'une ligne vide est retirée');

(async () => {
  const sent = [];
  const resend = { emails: { send: async (m) => { sent.push(m); return { error: null }; } } };
  const storage = (list) => ({ storage: { from: () => ({ download: async () => ({ data: { text: async () => JSON.stringify(list) } }) }) } });
  // Adresses par variable d'environnement : prioritaires.
  process.env.ADMIN_NOTIFY_EMAILS = 'a@x.fr,b@y.fr';
  await n.notifyAdmins({ db: storage([]), resend, from: 'Aura <noreply@x.fr>' }, 'Sujet', '<p>x</p>');
  assert.deepEqual(sent.at(-1).to, ['a@x.fr', 'b@y.fr']);
  // Une erreur de Resend ou de stockage ne remonte jamais (le paiement ne doit pas échouer à cause d'une alerte).
  const broken = { emails: { send: async () => { throw new Error('panne'); } } };
  await n.notifyAdmins({ db: storage([]), resend: broken, from: 'x' }, 'S', 'h');
  delete process.env.ADMIN_NOTIFY_EMAILS;
  const before = sent.length;
  await n.notifyAdmins({ db: { storage: { from: () => ({ download: async () => { throw new Error('réseau'); } }) } }, resend, from: 'x' }, 'S', 'h');
  assert.equal(sent.length, before, 'aucune adresse lisible : aucun envoi');
  console.log('Alertes admin : destinataires, montants, échappement et pannes sans effet sur le paiement — OK');
})().catch((e) => { console.error(e); process.exit(1); });

// Alerte tchat : le lien ouvre la console du tchat.
{
  const assert = require('node:assert');
  const n2 = require('../dist/admin-notify.js');
  const h = n2.alertHtml('Léa vient de payer le tchat', [['Montant', '20 €']], 'https://x.fr', { path: '/chat-admin', label: '→ Ouvrir la console du tchat' });
  assert.ok(h.includes('href="https://x.fr/chat-admin"') && h.includes('Ouvrir la console du tchat'));
  assert.ok(n2.alertHtml('P', [], 'https://x.fr').includes('href="https://x.fr/admin.html"'));
  console.log('ok lien console tchat');
}
