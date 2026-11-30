-- Observation libre et prise de main explicite, limitée à une conversation.
-- La génération invalide aussi les réponses préparées avant une pause/reprise rapide.
BEGIN;
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS ai_generation integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION chat_ai_control(p_room uuid, p_paused boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms;
BEGIN
 IF p_paused IS NULL THEN RAISE EXCEPTION 'Valeur invalide'; END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF r.state='ended' THEN RAISE EXCEPTION 'Conversation terminée'; END IF;
 UPDATE chat_rooms SET ai_paused=p_paused,
   ai_generation=ai_generation + CASE WHEN ai_paused IS DISTINCT FROM p_paused THEN 1 ELSE 0 END
 WHERE id=p_room RETURNING * INTO r;
 RETURN jsonb_build_object('ai_paused',r.ai_paused,'ai_generation',r.ai_generation);
END $$;

-- Verrous dans le même ordre que chat_action : présence, conversation, compte.
-- Un envoi en cours finit avant la prise de main ; aucun ne passe après sa confirmation.
CREATE OR REPLACE FUNCTION chat_ai_send_guarded(p_room uuid, p_body text, p_request uuid, p_generation integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; result jsonb;
BEGIN
 PERFORM 1 FROM chat_presence WHERE id=true FOR UPDATE;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND OR r.state<>'active' OR r.ai_paused OR r.ai_generation IS DISTINCT FROM p_generation THEN
   RETURN jsonb_build_object('sent',false);
 END IF;
 result := chat_action(p_room,'laura','send',p_body,p_request);
 UPDATE chat_messages SET ai=true WHERE room_id=p_room AND request_id=p_request;
 RETURN jsonb_build_object('sent',true,'room',result);
END $$;

-- Protège également les envois d'une ancienne version pendant le déploiement.
CREATE OR REPLACE FUNCTION chat_ai_send(p_room uuid, p_body text, p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb;
BEGIN
 result := chat_ai_send_guarded(p_room,p_body,p_request,0);
 RETURN result;
END $$;

-- Un message manuel coupe l'IA et est envoyé dans une seule transaction.
CREATE OR REPLACE FUNCTION chat_human_send(p_room uuid, p_body text, p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM 1 FROM chat_presence WHERE id=true FOR UPDATE;
 PERFORM chat_ai_control(p_room,true);
 RETURN chat_action(p_room,'laura','send',p_body,p_request);
END $$;

-- Une relance/erreur préparée avant la prise de main ne peut pas fermer l'échange humain.
CREATE OR REPLACE FUNCTION chat_ai_stop_guarded(p_room uuid, p_generation integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; result jsonb;
BEGIN
 PERFORM 1 FROM chat_presence WHERE id=true FOR UPDATE;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND OR r.state<>'active' OR r.ai_paused OR r.ai_generation IS DISTINCT FROM p_generation THEN
   RETURN jsonb_build_object('stopped',false);
 END IF;
 result := chat_action(p_room,'laura','stop');
 UPDATE chat_rooms SET state='ended',ended_at=now() WHERE id=p_room AND state='paused';
 RETURN jsonb_build_object('stopped',true,'room',result);
END $$;

REVOKE ALL ON FUNCTION chat_ai_control(uuid,boolean), chat_ai_send_guarded(uuid,text,uuid,integer), chat_human_send(uuid,text,uuid), chat_ai_stop_guarded(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_ai_control(uuid,boolean), chat_ai_send_guarded(uuid,text,uuid,integer), chat_human_send(uuid,text,uuid), chat_ai_stop_guarded(uuid,integer) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
