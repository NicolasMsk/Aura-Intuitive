-- Apply after 20261130_manual_takeover.sql, before deploying the matching server.
-- Preserve the existing setting on reruns and preserve all human takeovers on restart.
BEGIN;
ALTER TABLE chat_presence ADD COLUMN IF NOT EXISTS ai_enabled boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION chat_ai_global_control(p_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF p_enabled IS NULL THEN RAISE EXCEPTION 'Valeur invalide'; END IF;
 PERFORM 1 FROM chat_presence WHERE id=true FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Présence introuvable'; END IF;
 UPDATE chat_presence SET ai_enabled=p_enabled WHERE id=true;
 IF NOT p_enabled THEN
  -- Also invalidate workers on other server processes, including during a quick off/on.
  -- Do not end the consultation or change Aura's public availability.
  UPDATE chat_rooms SET ai_paused=true,ai_generation=ai_generation+1
   WHERE state<>'ended' AND NOT ai_paused;
 END IF;
 -- Turning on permits future automatic conversations; existing human rooms stay human.
 RETURN jsonb_build_object('enabled',p_enabled);
END $$;

CREATE OR REPLACE FUNCTION chat_ai_control(p_room uuid, p_paused boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; enabled boolean;
BEGIN
 IF p_paused IS NULL THEN RAISE EXCEPTION 'Valeur invalide'; END IF;
 SELECT ai_enabled INTO enabled FROM chat_presence WHERE id=true FOR UPDATE;
 IF NOT p_paused AND enabled IS DISTINCT FROM true THEN RAISE EXCEPTION 'Grok est éteint'; END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF r.state='ended' THEN RAISE EXCEPTION 'Conversation terminée'; END IF;
 UPDATE chat_rooms SET ai_paused=p_paused,
   ai_generation=ai_generation + CASE WHEN ai_paused IS DISTINCT FROM p_paused THEN 1 ELSE 0 END
 WHERE id=p_room RETURNING * INTO r;
 RETURN jsonb_build_object('ai_paused',r.ai_paused,'ai_generation',r.ai_generation);
END $$;

-- All automatic sends take the same presence lock as the switch, before room/account locks.
-- Once OFF has been confirmed, no automatic send or close can commit after it.
CREATE OR REPLACE FUNCTION chat_ai_send_guarded(p_room uuid, p_body text, p_request uuid, p_generation integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; result jsonb; enabled boolean;
BEGIN
 SELECT ai_enabled INTO enabled FROM chat_presence WHERE id=true FOR UPDATE;
 IF enabled IS DISTINCT FROM true THEN RETURN jsonb_build_object('sent',false); END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND OR r.state<>'active' OR r.ai_paused OR r.ai_generation IS DISTINCT FROM p_generation THEN
   RETURN jsonb_build_object('sent',false);
 END IF;
 result := chat_action(p_room,'laura','send',p_body,p_request);
 UPDATE chat_messages SET ai=true WHERE room_id=p_room AND request_id=p_request;
 RETURN jsonb_build_object('sent',true,'room',result);
END $$;

CREATE OR REPLACE FUNCTION chat_ai_stop_guarded(p_room uuid, p_generation integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; result jsonb; enabled boolean;
BEGIN
 SELECT ai_enabled INTO enabled FROM chat_presence WHERE id=true FOR UPDATE;
 IF enabled IS DISTINCT FROM true THEN RETURN jsonb_build_object('stopped',false); END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND OR r.state<>'active' OR r.ai_paused OR r.ai_generation IS DISTINCT FROM p_generation THEN
   RETURN jsonb_build_object('stopped',false);
 END IF;
 result := chat_action(p_room,'laura','stop');
 UPDATE chat_rooms SET state='ended',ended_at=now() WHERE id=p_room AND state='paused';
 RETURN jsonb_build_object('stopped',true,'room',result);
END $$;

-- A worker heartbeat captured before OFF must not pause/close a human conversation.
CREATE OR REPLACE FUNCTION chat_ai_heartbeat_guarded(p_room uuid, p_generation integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; result jsonb; enabled boolean;
BEGIN
 SELECT ai_enabled INTO enabled FROM chat_presence WHERE id=true FOR UPDATE;
 IF enabled IS DISTINCT FROM true THEN RETURN jsonb_build_object('skipped',true); END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND OR r.state<>'active' OR r.ai_paused OR r.ai_generation IS DISTINCT FROM p_generation THEN
   RETURN jsonb_build_object('skipped',true);
 END IF;
 result := chat_action(p_room,'laura','heartbeat');
 IF result->>'state'='paused' THEN
  UPDATE chat_rooms SET state='ended',ended_at=now() WHERE id=p_room AND state='paused';
 END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION chat_ai_start(p_room uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; t timestamptz := clock_timestamp(); avail integer; enabled boolean;
BEGIN
 SELECT ai_enabled INTO enabled FROM chat_presence WHERE id=true FOR UPDATE;
 IF enabled IS DISTINCT FROM true THEN RAISE EXCEPTION 'Grok est éteint'; END IF;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF r.ai_paused OR r.state='ended' THEN RAISE EXCEPTION 'Conversation reprise par Aura ou terminée'; END IF;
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

REVOKE ALL ON FUNCTION chat_ai_global_control(boolean), chat_ai_control(uuid,boolean), chat_ai_send_guarded(uuid,text,uuid,integer), chat_ai_stop_guarded(uuid,integer), chat_ai_heartbeat_guarded(uuid,integer), chat_ai_start(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_ai_global_control(boolean), chat_ai_control(uuid,boolean), chat_ai_send_guarded(uuid,text,uuid,integer), chat_ai_stop_guarded(uuid,integer), chat_ai_heartbeat_guarded(uuid,integer), chat_ai_start(uuid) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
