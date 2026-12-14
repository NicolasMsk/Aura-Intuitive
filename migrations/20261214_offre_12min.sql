-- Chat : une seule offre, 12 minutes pour 20 € (le 14/12/2026).
INSERT INTO packages (id, kind, name, description, minutes, service, price_cents, active, sort, returning_only)
VALUES ('minutes_12', 'minutes', '12 minutes', 'Chat privé avec Aura', 12, NULL, 2000, true, 2, false)
ON CONFLICT (id) DO UPDATE SET price_cents = 2000, minutes = 12, active = true;
UPDATE packages SET active = false WHERE id = 'minutes_10';
