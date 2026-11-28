-- Espace client : comptes, offres, transactions, rattachement des consultations et du chat.
-- Requires schema.sql and 20261127_live_chat.sql. Safe to re-run.

CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
 email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
 password_hash text NOT NULL,
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
 balance_seconds integer NOT NULL DEFAULT 0 CHECK (balance_seconds >= 0),
 minutes_balance numeric(10,2) GENERATED ALWAYS AS (round(balance_seconds / 60.0, 2)) STORED,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users(email);

CREATE TABLE IF NOT EXISTS password_resets (
 token_hash text PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS packages (
 id text PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('minutes','one_shot')),
 name text NOT NULL,
 description text NOT NULL DEFAULT '',
 minutes integer CHECK (minutes > 0),
 service text,
 price_cents integer NOT NULL CHECK (price_cents > 0),
 active boolean NOT NULL DEFAULT true,
 sort integer NOT NULL DEFAULT 0,
 CHECK ((kind = 'minutes') = (minutes IS NOT NULL)),
 CHECK ((kind = 'one_shot') = (service IS NOT NULL))
);
INSERT INTO packages (id, kind, name, description, minutes, service, price_cents, sort) VALUES
 ('minutes_5',  'minutes', '5 minutes',  'Chat privé avec Laura',              5,  NULL, 500,  1),
 ('minutes_10', 'minutes', '10 minutes', 'Chat privé avec Laura',              10, NULL, 1000, 2),
 ('minutes_20', 'minutes', '20 minutes', 'Chat privé avec Laura',              20, NULL, 2000, 3),
 ('oneshot_ouinon',   'one_shot', 'Réponse Oui / Non',     'Une question, une réponse claire par e-mail', NULL, 'Réponse Oui / Non',     100,  10),
 ('oneshot_ressenti', 'one_shot', 'Consultation Ressenti', 'Guidance complète, ressentis et datation',    NULL, 'Consultation Ressenti', 1000, 11)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS transactions (
 id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
 user_id uuid NOT NULL REFERENCES users(id),
 kind text NOT NULL CHECK (kind IN ('purchase','chat_usage','adjustment')),
 package_id text REFERENCES packages(id),
 amount_cents integer NOT NULL DEFAULT 0,
 seconds_delta integer NOT NULL DEFAULT 0,
 stripe_session_id text UNIQUE,
 consultation_id uuid REFERENCES consultations(id),
 chat_room_id uuid REFERENCES chat_rooms(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transactions_user ON transactions(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS transactions_room_usage ON transactions(chat_room_id) WHERE kind = 'chat_usage';

ALTER TABLE consultations ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id);
ALTER TABLE consultations ADD COLUMN IF NOT EXISTS package_id text REFERENCES packages(id);
CREATE INDEX IF NOT EXISTS consultations_user ON consultations(user_id, created_at DESC);

ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id);
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS segment_seconds integer NOT NULL DEFAULT 0;
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS used_seconds integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS chat_rooms_user ON chat_rooms(user_id);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;

-- Paiement Stripe d'un compte : idempotent par session, montant contrôlé contre l'offre.
CREATE OR REPLACE FUNCTION account_purchase(p_session text, p_user uuid, p_package text, p_amount integer, p_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE pk packages; c_id uuid; bal integer;
BEGIN
 SELECT * INTO pk FROM packages WHERE id = p_package;
 IF NOT FOUND THEN RAISE EXCEPTION 'Offre inconnue'; END IF;
 IF p_amount <> pk.price_cents THEN RAISE EXCEPTION 'Montant incohérent'; END IF;
 SELECT balance_seconds INTO bal FROM users WHERE id = p_user FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Compte introuvable'; END IF;
 INSERT INTO transactions(user_id, kind, package_id, amount_cents, seconds_delta, stripe_session_id)
 VALUES (p_user, 'purchase', p_package, p_amount, coalesce(pk.minutes, 0) * 60, p_session)
 ON CONFLICT (stripe_session_id) DO NOTHING;
 IF NOT FOUND THEN RETURN jsonb_build_object('inserted', false, 'kind', pk.kind); END IF;
 IF pk.kind = 'minutes' THEN
   UPDATE users SET balance_seconds = balance_seconds + pk.minutes * 60, updated_at = now()
   WHERE id = p_user RETURNING balance_seconds INTO bal;
 ELSE
   INSERT INTO consultations(stripe_session_id, service, amount, status, customer_email, user_id, package_id)
   VALUES (p_session, pk.service, p_amount / 100.0, 'paid', p_email, p_user, p_package)
   ON CONFLICT (stripe_session_id) DO UPDATE
     SET user_id = coalesce(consultations.user_id, excluded.user_id),
         package_id = coalesce(consultations.package_id, excluded.package_id)
   RETURNING id INTO c_id;
   UPDATE transactions SET consultation_id = c_id WHERE stripe_session_id = p_session;
 END IF;
 RETURN jsonb_build_object('inserted', true, 'kind', pk.kind, 'balance_seconds', bal, 'consultation_id', c_id);
END $$;

-- Chat : même logique qu'avant ; une conversation rattachée à un compte consomme le solde du compte.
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

REVOKE ALL ON FUNCTION account_purchase(text,uuid,text,integer,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION chat_action(uuid,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION account_purchase(text,uuid,text,integer,text) TO service_role;
GRANT EXECUTE ON FUNCTION chat_action(uuid,text,text,text,uuid) TO service_role;
