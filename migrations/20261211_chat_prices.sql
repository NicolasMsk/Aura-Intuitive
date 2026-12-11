-- Nouveaux packs de chat : 5 min = 5 € (1 €/min), 10 min = 9 € (0,90 €/min), 20 min = 15 € (0,75 €/min).
UPDATE packages SET price_cents = 500  WHERE id = 'minutes_5';
UPDATE packages SET price_cents = 900  WHERE id = 'minutes_10';
UPDATE packages SET price_cents = 1500 WHERE id = 'minutes_20';
