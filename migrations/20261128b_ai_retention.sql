-- IA du chat (transparence + brouillons) et fidélisation. Requires 20261128_accounts.sql. Safe to re-run.

-- Chaque message écrit par l'IA est marqué : l'interface l'affiche au client.
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS ai boolean NOT NULL DEFAULT false;

-- Mode brouillon : l'IA propose, Laura valide. Un brouillon par message client.
CREATE TABLE IF NOT EXISTS ai_drafts (
 client_message_id uuid PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
 room_id uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
 body text NOT NULL,
 provider text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_drafts_room ON ai_drafts(room_id, created_at DESC);
ALTER TABLE ai_drafts ENABLE ROW LEVEL SECURITY;

-- L'IA se retire d'une conversation sensible (détresse) : Laura reprend la main.
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS ai_paused boolean NOT NULL DEFAULT false;

-- Envoi d'un message IA : même contrôle que chat_action, marquage `ai` dans la même transaction.
CREATE OR REPLACE FUNCTION chat_ai_send(p_room uuid, p_body text, p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r jsonb;
BEGIN
 r := chat_action(p_room, 'laura', 'send', p_body, p_request);
 UPDATE chat_messages SET ai = true WHERE room_id = p_room AND request_id = p_request;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION chat_ai_send(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_ai_send(uuid,text,uuid) TO service_role;

-- Fidélisation : consentement explicite (décoché par défaut) et relance unique après une réponse.
ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE consultations ADD COLUMN IF NOT EXISTS followup_sent_at timestamptz;

-- Offre fidélité : réservée aux comptes ayant déjà reçu au moins une réponse (contrôle côté serveur).
ALTER TABLE packages ADD COLUMN IF NOT EXISTS returning_only boolean NOT NULL DEFAULT false;
INSERT INTO packages (id, kind, name, description, minutes, service, price_cents, sort, returning_only) VALUES
 ('oneshot_ressenti_fidelite', 'one_shot', 'Consultation Ressenti — fidélité', 'Votre nouvelle guidance complète, à moitié prix', NULL, 'Consultation Ressenti', 500, 9, true)
ON CONFLICT (id) DO NOTHING;
