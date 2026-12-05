// Real initialization, not a test: reads the human archive and saves one private persona.
// It never generates client drafts or sends emails. Build first, then: node scripts/prepare-email-persona.cjs
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');
const { EmailAssistant } = require('../dist/email-ai');

async function main() {
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
  const assistant = new EmailAssistant(db);
  const p = await assistant.buildPersona();
  console.log(JSON.stringify({ savedAt: p.savedAt, sourceCount: p.sourceCount, counts: p.counts, persona: p.persona }, null, 2));
}
void main().catch(() => { console.error('Initialisation du persona impossible. Vérifiez les accès Supabase et xAI.'); process.exitCode = 1; });
