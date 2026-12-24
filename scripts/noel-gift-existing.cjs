// Offre spéciale Noël : 10 minutes de tchat ajoutées UNE fois à chaque compte existant.
// Même clé que l'inscription (transactions.stripe_session_id = 'noel2026:<compte>', unique) : relancer ne double jamais rien.
// Usage (depuis un dossier avec le .env de prod) : node scripts/noel-gift-existing.cjs          → simulation, n'écrit rien
//                                                  node scripts/noel-gift-existing.cjs --go     → crédite
// Refuse de tourner pendant un tchat en cours (le solde est alors en train d'être décompté).
const { createClient } = require('@supabase/supabase-js');
process.loadEnvFile(process.env.ENV_FILE || '.env');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const SECONDS = 600, KEY = 'noel2026:', GO = process.argv.includes('--go');

(async () => {
  const active = await db.from('chat_rooms').select('id').eq('state', 'active');
  if (active.error) throw new Error(active.error.message);
  if (active.data.length) { console.log('Un tchat est en cours : relancez quand il sera terminé.'); process.exit(2); }
  const users = await db.from('users').select('id,balance_seconds').order('created_at');
  if (users.error) throw new Error(users.error.message);
  const done = await db.from('transactions').select('user_id').like('stripe_session_id', KEY + '%');
  if (done.error) throw new Error(done.error.message);
  const already = new Set(done.data.map((t) => t.user_id));
  const todo = users.data.filter((u) => !already.has(u.id));
  console.log(`${users.data.length} comptes, ${already.size} déjà crédités, ${todo.length} à créditer${GO ? '' : ' (simulation)'}`);
  if (!GO) return;
  let ok = 0, skipped = 0;
  for (const u of todo) {
    const ins = await db.from('transactions').insert({ user_id: u.id, kind: 'adjustment', seconds_delta: SECONDS, stripe_session_id: KEY + u.id });
    if (ins.error) { skipped++; continue; } // déjà offert entre-temps (inscription simultanée)
    const cur = await db.from('users').select('balance_seconds').eq('id', u.id).single();
    const up = await db.from('users').update({ balance_seconds: (cur.data?.balance_seconds ?? 0) + SECONDS, updated_at: new Date().toISOString() }).eq('id', u.id);
    if (up.error) { console.error('Solde non mis à jour pour un compte :', up.error.message); continue; }
    ok++;
  }
  console.log(`Crédités : ${ok}, ignorés : ${skipped}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
