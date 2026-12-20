-- Notes d'Aura par cliente + résumé de la dernière conversation écrit par Grok à la fin de chaque chat.
-- Requires 20261128_accounts.sql. Safe to re-run.
CREATE TABLE IF NOT EXISTS chat_client_notes (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 notes text NOT NULL DEFAULT '',
 summary text NOT NULL DEFAULT '',
 summary_room uuid REFERENCES chat_rooms(id) ON DELETE SET NULL,
 summary_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chat_client_notes ENABLE ROW LEVEL SECURITY;
