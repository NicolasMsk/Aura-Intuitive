-- Statut choisi par Laura (« En ligne » ou « Occupée »), conservé même quand sa console est fermée.
-- « Hors ligne » reste available = false.
ALTER TABLE chat_presence ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'online' CHECK (mode IN ('online','busy'));
