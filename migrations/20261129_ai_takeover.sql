-- L'IA tient le chat quand la console de Laura est fermée : plusieurs échanges peuvent avoir lieu en même temps.
DROP INDEX IF EXISTS chat_one_active;

-- Démarrage d'un échange tenu par l'IA (le client clique « Commencer ») : client présent et crédit disponible.
CREATE OR REPLACE FUNCTION chat_ai_start(p_room uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; t timestamptz := clock_timestamp(); avail integer;
BEGIN
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF r.user_id IS NULL THEN avail := r.remaining_seconds;
 ELSE SELECT balance_seconds INTO avail FROM users WHERE id=r.user_id;
 END IF;
 IF COALESCE(avail,0)<=0 OR r.client_seen IS NULL OR r.client_seen<t-interval '20 seconds' THEN
   RAISE EXCEPTION 'Client absent ou crédit insuffisant';
 END IF;
 IF r.state<>'active' THEN
   UPDATE chat_rooms SET state='active',settled_at=t,admin_seen=t,segment_seconds=0 WHERE id=p_room;
 END IF;
 RETURN jsonb_build_object('started', r.state<>'active');
END $$;
REVOKE ALL ON FUNCTION chat_ai_start(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_ai_start(uuid) TO service_role;

-- Minutes offertes par Laura depuis sa console (ajout atomique au solde du client).
CREATE OR REPLACE FUNCTION chat_gift(p_room uuid, p_seconds integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; bal integer;
BEGIN
 IF p_seconds<=0 OR p_seconds>3600 THEN RAISE EXCEPTION 'Durée invalide'; END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF r.user_id IS NULL THEN
   UPDATE chat_rooms SET remaining_seconds=remaining_seconds+p_seconds WHERE id=p_room RETURNING remaining_seconds INTO bal;
 ELSE
   UPDATE users SET balance_seconds=balance_seconds+p_seconds, updated_at=now() WHERE id=r.user_id RETURNING balance_seconds INTO bal;
   INSERT INTO transactions(user_id,kind,seconds_delta) VALUES(r.user_id,'adjustment',p_seconds);
 END IF;
 RETURN jsonb_build_object('balance_seconds', bal);
END $$;
REVOKE ALL ON FUNCTION chat_gift(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_gift(uuid,integer) TO service_role;
