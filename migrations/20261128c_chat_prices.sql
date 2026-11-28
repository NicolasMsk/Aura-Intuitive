-- Nouveaux packs de chat : 5 min = 4 € (0,80 €/min), 10 min = 7 € (0,70 €/min), 20 min = 12 € (0,60 €/min).
-- account_purchase vérifie le montant payé contre price_cents : aucune autre modification nécessaire.
UPDATE packages SET price_cents = 400  WHERE id = 'minutes_5';
UPDATE packages SET price_cents = 700  WHERE id = 'minutes_10';
UPDATE packages SET price_cents = 1200 WHERE id = 'minutes_20';
