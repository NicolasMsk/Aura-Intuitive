-- Run once in the existing Supabase SQL editor before CHAT_ENABLED=true.
CREATE TABLE IF NOT EXISTS chat_presence (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), available boolean NOT NULL DEFAULT false,
 heartbeat timestamptz NOT NULL DEFAULT now()
);
INSERT INTO chat_presence(id) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS chat_rooms (
 id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), visitor_hash text NOT NULL,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 remaining_seconds integer NOT NULL DEFAULT 0 CHECK(remaining_seconds >= 0),
 state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','active','paused')),
 settled_at timestamptz, client_seen timestamptz, admin_seen timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_rooms_visitor ON chat_rooms(visitor_hash);
CREATE UNIQUE INDEX IF NOT EXISTS chat_one_active ON chat_rooms ((state)) WHERE state='active';
CREATE TABLE IF NOT EXISTS chat_messages (
 id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), room_id uuid NOT NULL REFERENCES chat_rooms(id),
 sender text NOT NULL CHECK(sender IN ('client','laura')),
 body text NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
 request_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(room_id, request_id)
);
CREATE INDEX IF NOT EXISTS chat_messages_room ON chat_messages(room_id,created_at,id);
CREATE TABLE IF NOT EXISTS chat_payments (
 stripe_session_id text PRIMARY KEY, room_id uuid NOT NULL REFERENCES chat_rooms(id),
 seconds integer NOT NULL CHECK(seconds IN (300,600,1200)), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chat_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_payments ENABLE ROW LEVEL SECURITY;
-- All RPCs are service-role only; no browser access, including through RPC.
CREATE OR REPLACE FUNCTION chat_credit(p_session text,p_room uuid,p_seconds integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 INSERT INTO chat_payments(stripe_session_id,room_id,seconds) VALUES(p_session,p_room,p_seconds) ON CONFLICT DO NOTHING;
 IF FOUND THEN UPDATE chat_rooms SET remaining_seconds=remaining_seconds+p_seconds WHERE id=p_room; END IF;
END $$;
-- Serialized transitions and message insertion: the database clock is authoritative.
CREATE OR REPLACE FUNCTION chat_action(p_room uuid,p_actor text,p_action text,p_body text DEFAULT NULL,p_request uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chat_rooms; t timestamptz; cutoff timestamptz; elapsed integer; presence chat_presence;
BEGIN
 SELECT * INTO presence FROM chat_presence WHERE id=true FOR UPDATE;
 SELECT * INTO r FROM chat_rooms WHERE id=p_room FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conversation introuvable'; END IF;
 t := clock_timestamp();
 IF p_actor NOT IN ('client','laura') THEN RAISE EXCEPTION 'Acteur invalide'; END IF;
 IF r.state='active' THEN
   cutoff := LEAST(t,r.client_seen+interval '30 seconds',r.admin_seen+interval '30 seconds');
   elapsed := GREATEST(0,FLOOR(EXTRACT(epoch FROM cutoff-r.settled_at))::integer);
   r.remaining_seconds := GREATEST(0,r.remaining_seconds-elapsed);
   r.settled_at := r.settled_at + elapsed * interval '1 second';
   IF cutoff<t OR r.remaining_seconds=0 THEN r.state:='paused'; END IF;
 END IF;
 IF p_action='start' THEN
   IF p_actor<>'laura' OR NOT presence.available OR presence.heartbeat<t-interval '30 seconds'
     OR r.remaining_seconds=0 OR r.client_seen IS NULL OR r.client_seen<t-interval '20 seconds'
     OR EXISTS(SELECT 1 FROM chat_rooms WHERE state='active' AND id<>p_room)
   THEN RAISE EXCEPTION 'Client absent, crédit insuffisant ou Laura occupée'; END IF;
   IF r.state<>'active' THEN r.state:='active'; r.settled_at:=t; r.admin_seen:=t; END IF;
 ELSIF p_action='stop' THEN r.state:='paused';
 ELSIF p_action='send' THEN
   IF r.state<>'active' THEN RAISE EXCEPTION 'Le chat est en pause'; END IF;
   INSERT INTO chat_messages(room_id,sender,body,request_id) VALUES(p_room,p_actor,p_body,p_request) ON CONFLICT DO NOTHING;
 ELSIF p_action<>'heartbeat' THEN RAISE EXCEPTION 'Action invalide';
 END IF;
 IF p_actor='client' THEN r.client_seen:=t; ELSE r.admin_seen:=t; END IF;
 UPDATE chat_rooms SET state=r.state,remaining_seconds=r.remaining_seconds,settled_at=r.settled_at,
 client_seen=r.client_seen,admin_seen=r.admin_seen WHERE id=p_room;
 RETURN to_jsonb(r)-'visitor_hash';
END $$;
REVOKE ALL ON FUNCTION chat_credit(text,uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION chat_action(uuid,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION chat_credit(text,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION chat_action(uuid,text,text,text,uuid) TO service_role;
