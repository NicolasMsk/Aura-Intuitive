-- Une conversation commence puis se termine : le client peut la terminer quand il veut, c'est définitif.
ALTER TABLE chat_rooms DROP CONSTRAINT IF EXISTS chat_rooms_state_check;
ALTER TABLE chat_rooms ADD CONSTRAINT chat_rooms_state_check CHECK (state IN ('waiting','active','paused','ended'));
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS ended_at timestamptz;

CREATE OR REPLACE FUNCTION chat_action(p_room uuid,p_actor text,p_action text,p_body text DEFAULT NULL,p_request uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; t timestamptz; cutoff timestamptz; elapsed integer; charged integer := 0;
 avail integer; old_state text; presence chat_presence;
BEGIN
 SELECT * INTO presence FROM chat_presence WHERE id=true FOR UPDATE;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF p_actor NOT IN ('client','laura') THEN RAISE EXCEPTION 'Acteur invalide'; END IF;
 t := clock_timestamp();
 old_state := r.state;
 IF r.user_id IS NULL THEN avail := r.remaining_seconds;
 ELSE SELECT balance_seconds INTO avail FROM users WHERE id=r.user_id FOR UPDATE;
 END IF;
 -- Conversation terminée par le client : définitive, plus de reprise ni de message.
 IF r.state='ended' THEN
   IF p_action IN ('start','send') THEN RAISE EXCEPTION 'Conversation terminée'; END IF;
   RETURN (to_jsonb(r)-'visitor_hash') || jsonb_build_object('remaining_seconds',avail,'ended',false);
 END IF;
 IF r.state='active' THEN
   cutoff := LEAST(t,r.client_seen+interval '30 seconds',r.admin_seen+interval '30 seconds');
   elapsed := GREATEST(0,FLOOR(EXTRACT(epoch FROM cutoff-r.settled_at))::integer);
   charged := LEAST(elapsed, avail);
   avail := avail - charged;
   r.settled_at := r.settled_at + elapsed * interval '1 second';
   r.segment_seconds := r.segment_seconds + charged;
   r.used_seconds := r.used_seconds + charged;
   IF cutoff<t OR avail=0 THEN r.state:='paused'; END IF;
 END IF;
 IF p_action='start' THEN
   IF p_actor<>'laura' OR NOT presence.available OR presence.heartbeat<t-interval '30 seconds'
     OR avail=0 OR r.client_seen IS NULL OR r.client_seen<t-interval '20 seconds'
     OR EXISTS(SELECT 1 FROM chat_rooms WHERE state='active' AND id<>p_room)
   THEN RAISE EXCEPTION 'Client absent, crédit insuffisant ou Laura occupée'; END IF;
   IF r.state<>'active' THEN r.state:='active'; r.settled_at:=t; r.admin_seen:=t; r.segment_seconds:=0; END IF;
 ELSIF p_action='stop' THEN r.state:='paused';
 ELSIF p_action='send' THEN
   IF r.state<>'active' THEN RAISE EXCEPTION 'Le chat est en pause'; END IF;
   INSERT INTO chat_messages(room_id,sender,body,request_id) VALUES(p_room,p_actor,p_body,p_request) ON CONFLICT DO NOTHING;
 ELSIF p_action<>'heartbeat' THEN RAISE EXCEPTION 'Action invalide';
 END IF;
 IF p_actor='client' THEN r.client_seen:=t; ELSE r.admin_seen:=t; END IF;
 IF r.user_id IS NULL THEN r.remaining_seconds := avail;
 ELSIF charged > 0 THEN
   UPDATE users SET balance_seconds=avail, updated_at=now() WHERE id=r.user_id;
   INSERT INTO transactions(user_id,kind,seconds_delta,chat_room_id) VALUES(r.user_id,'chat_usage',-charged,r.id)
   ON CONFLICT (chat_room_id) WHERE kind='chat_usage'
   DO UPDATE SET seconds_delta=transactions.seconds_delta-charged, updated_at=now();
 END IF;
 UPDATE chat_rooms SET state=r.state,remaining_seconds=r.remaining_seconds,settled_at=r.settled_at,
  client_seen=r.client_seen,admin_seen=r.admin_seen,segment_seconds=r.segment_seconds,used_seconds=r.used_seconds
 WHERE id=p_room;
 RETURN (to_jsonb(r)-'visitor_hash') || jsonb_build_object('remaining_seconds',avail,
  'ended', old_state='active' AND r.state<>'active');
END $$;
REVOKE ALL ON FUNCTION chat_action(uuid,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_action(uuid,text,text,text,uuid) TO service_role;

-- Démarrage par l'IA : refusé pour une conversation terminée.
CREATE OR REPLACE FUNCTION chat_ai_start(p_room uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; t timestamptz := clock_timestamp(); avail integer;
BEGIN
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 IF r.state='ended' THEN RAISE EXCEPTION 'Conversation terminée'; END IF;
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
