-- Offre chat unique : 10 minutes à 10 €, +3 minutes au premier achat (code). Ressenti à 8 €.
UPDATE packages SET price_cents = 1000, active = true WHERE id = 'minutes_10';
UPDATE packages SET active = false WHERE id IN ('minutes_5', 'minutes_20');
UPDATE packages SET price_cents = 800 WHERE id = 'oneshot_ressenti';
