-- Human phone consultations, independent from chat credit and voice agents.
BEGIN;
CREATE TABLE IF NOT EXISTS aura_call_settings (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), enabled boolean NOT NULL DEFAULT false
);
INSERT INTO aura_call_settings(id) VALUES(true) ON CONFLICT DO NOTHING;
-- Stripe events may arrive out of order: remember a refund even before its purchase webhook.
CREATE TABLE IF NOT EXISTS aura_call_refunds (
 stripe_payment_intent_id text PRIMARY KEY, refunded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE aura_call_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON aura_call_refunds FROM anon,authenticated;
GRANT ALL ON aura_call_refunds TO service_role;
CREATE TABLE IF NOT EXISTS aura_call_slots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), starts_at timestamptz NOT NULL UNIQUE,
 ends_at timestamptz NOT NULL, available boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), CHECK(ends_at=starts_at+interval '30 minutes')
);
CREATE TABLE IF NOT EXISTS aura_call_purchases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
 stripe_session_id text NOT NULL UNIQUE, stripe_payment_intent_id text NOT NULL UNIQUE,
 amount_cents integer NOT NULL CHECK(amount_cents=7000),
 status text NOT NULL DEFAULT 'paid' CHECK(status IN ('paid','refunded')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS aura_call_bookings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_id uuid NOT NULL REFERENCES aura_call_purchases(id),
 slot_id uuid NOT NULL REFERENCES aura_call_slots(id), phone text NOT NULL CHECK(phone ~ '^\+[1-9][0-9]{7,14}$'),
 status text NOT NULL DEFAULT 'booked' CHECK(status IN ('booked','completed','cancelled')),
 early_execution_consent_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS aura_call_one_slot ON aura_call_bookings(slot_id) WHERE status IN ('booked','completed');
CREATE UNIQUE INDEX IF NOT EXISTS aura_call_one_purchase ON aura_call_bookings(purchase_id) WHERE status IN ('booked','completed');
CREATE INDEX IF NOT EXISTS aura_call_customer ON aura_call_purchases(user_id);
ALTER TABLE aura_call_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE aura_call_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE aura_call_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE aura_call_bookings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON aura_call_settings,aura_call_slots,aura_call_purchases,aura_call_bookings FROM anon,authenticated;
GRANT ALL ON aura_call_settings,aura_call_slots,aura_call_purchases,aura_call_bookings TO service_role;

CREATE OR REPLACE FUNCTION aura_call_purchase(p_session text,p_user uuid,p_amount integer,p_intent text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r aura_call_purchases; inserted boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_session IS NULL OR p_session !~ '^cs_[A-Za-z0-9_]+$' OR p_amount IS DISTINCT FROM 7000 OR p_intent IS NULL OR p_intent !~ '^pi_[A-Za-z0-9]+$' THEN RAISE EXCEPTION 'Paiement invalide'; END IF;
 INSERT INTO aura_call_purchases(user_id,stripe_session_id,amount_cents,stripe_payment_intent_id,status)
 VALUES(p_user,p_session,p_amount,p_intent,CASE WHEN EXISTS(SELECT 1 FROM aura_call_refunds WHERE stripe_payment_intent_id=p_intent) THEN 'refunded' ELSE 'paid' END)
 ON CONFLICT(stripe_session_id) DO NOTHING RETURNING * INTO r;
 inserted:=FOUND;
 IF NOT inserted THEN
  SELECT * INTO r FROM aura_call_purchases WHERE stripe_session_id=p_session;
  IF r.user_id IS DISTINCT FROM p_user OR r.amount_cents IS DISTINCT FROM p_amount OR r.stripe_payment_intent_id IS DISTINCT FROM p_intent THEN RAISE EXCEPTION 'Paiement incohérent'; END IF;
 END IF;
 RETURN jsonb_build_object('inserted',inserted,'purchase_id',r.id,'status',r.status);
END $$;

-- Every planning mutation uses the same transaction lock, preventing overlap and double booking.
CREATE OR REPLACE FUNCTION aura_call_available_slots()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.starts_at),'[]'::jsonb) FROM (
  SELECT s.id,s.starts_at,s.ends_at,s.available FROM aura_call_slots s
  WHERE s.available AND s.starts_at>=now()+interval '1 hour'
   AND EXISTS(SELECT 1 FROM aura_call_settings WHERE id=true AND enabled)
   AND NOT EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.slot_id=s.id AND b.status IN ('booked','completed'))
  ORDER BY s.starts_at LIMIT 1000
 ) s;
$$;

CREATE OR REPLACE FUNCTION aura_call_settings_set(p_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_enabled IS NULL THEN RAISE EXCEPTION 'Statut invalide'; END IF;
 UPDATE aura_call_settings SET enabled=p_enabled WHERE id=true;
 RETURN jsonb_build_object('enabled',p_enabled);
END $$;

CREATE OR REPLACE FUNCTION aura_call_slot_add(p_start timestamptz,p_count integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE t timestamptz; i integer;
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_start IS NULL OR p_start<now()+interval '1 hour' OR p_start>now()+interval '1 year'
  OR p_count IS NULL OR p_count<1 OR p_count>16 THEN RAISE EXCEPTION 'Créneaux invalides'; END IF;
 IF EXISTS(SELECT 1 FROM aura_call_slots s WHERE starts_at<p_start+p_count*interval '30 minutes' AND ends_at>p_start
   AND (available OR EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.slot_id=s.id AND b.status IN ('booked','completed')))) THEN
  RAISE EXCEPTION 'Ces horaires chevauchent un créneau existant';
 END IF;
 FOR i IN 0..p_count-1 LOOP
  t:=p_start+i*interval '30 minutes';
  INSERT INTO aura_call_slots(starts_at,ends_at) VALUES(t,t+interval '30 minutes')
   ON CONFLICT(starts_at) DO UPDATE SET available=true;
 END LOOP;
 RETURN jsonb_build_object('created',p_count);
END $$;

CREATE OR REPLACE FUNCTION aura_call_slot_set(p_slot uuid,p_available boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_available IS NULL THEN RAISE EXCEPTION 'Valeur invalide'; END IF;
 IF EXISTS(SELECT 1 FROM aura_call_bookings WHERE slot_id=p_slot AND status='booked') THEN RAISE EXCEPTION 'Ce créneau est réservé'; END IF;
 IF p_available AND EXISTS(
  SELECT 1 FROM aura_call_slots target JOIN aura_call_slots other ON target.id<>other.id
   AND other.starts_at<target.ends_at AND other.ends_at>target.starts_at
  WHERE target.id=p_slot AND (other.available OR EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.slot_id=other.id AND b.status IN ('booked','completed')))
 ) THEN RAISE EXCEPTION 'Ces horaires chevauchent un créneau existant'; END IF;
 UPDATE aura_call_slots SET available=p_available WHERE id=p_slot AND starts_at>now();
 IF NOT FOUND THEN RAISE EXCEPTION 'Créneau introuvable ou passé'; END IF;
 RETURN jsonb_build_object('updated',true);
END $$;

CREATE OR REPLACE FUNCTION aura_call_book(p_user uuid,p_purchase uuid,p_slot uuid,p_phone text,p_early_execution boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE purchase aura_call_purchases; slot aura_call_slots; booking aura_call_bookings;
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF NOT EXISTS(SELECT 1 FROM aura_call_settings WHERE id=true AND enabled) THEN RAISE EXCEPTION 'Le planning est momentanément fermé'; END IF;
 IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'Numéro invalide'; END IF;
 SELECT * INTO purchase FROM aura_call_purchases WHERE id=p_purchase AND user_id=p_user AND status='paid' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Aucun appel réglé disponible'; END IF;
 SELECT * INTO booking FROM aura_call_bookings WHERE purchase_id=p_purchase AND status IN ('booked','completed');
 IF FOUND THEN
  IF booking.slot_id=p_slot AND booking.phone=p_phone AND booking.status='booked' THEN RETURN to_jsonb(booking); END IF;
  RAISE EXCEPTION 'Cet appel est déjà réservé ou effectué';
 END IF;
 SELECT * INTO slot FROM aura_call_slots WHERE id=p_slot AND available AND starts_at>=now()+interval '1 hour' FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM aura_call_bookings WHERE slot_id=p_slot AND status IN ('booked','completed')) THEN RAISE EXCEPTION 'Ce créneau vient d’être réservé ou n’est plus disponible'; END IF;
 IF p_early_execution IS DISTINCT FROM true THEN RAISE EXCEPTION 'Accord pour cette date requis'; END IF;
 INSERT INTO aura_call_bookings(purchase_id,slot_id,phone,early_execution_consent_at)
 VALUES(p_purchase,p_slot,p_phone,CASE WHEN p_early_execution THEN now() ELSE NULL END) RETURNING * INTO booking;
 RETURN to_jsonb(booking);
END $$;

-- Aura manages cancellations; the paid appointment becomes available to book again, without a new payment.
CREATE OR REPLACE FUNCTION aura_call_booking_set(p_booking uuid,p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r aura_call_bookings;
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_status IS NULL OR p_status NOT IN ('cancelled','completed') THEN RAISE EXCEPTION 'Statut invalide'; END IF;
 SELECT * INTO r FROM aura_call_bookings WHERE id=p_booking FOR UPDATE;
 IF NOT FOUND OR r.status<>'booked' THEN RAISE EXCEPTION 'Rendez-vous introuvable ou déjà traité'; END IF;
 IF p_status='completed' AND EXISTS(SELECT 1 FROM aura_call_slots WHERE id=r.slot_id AND starts_at>now()) THEN RAISE EXCEPTION 'Cet appel n’a pas encore commencé'; END IF;
 UPDATE aura_call_bookings SET status=p_status,updated_at=now() WHERE id=p_booking RETURNING * INTO r;
 IF p_status='cancelled' THEN UPDATE aura_call_slots SET available=false WHERE id=r.slot_id; END IF;
 RETURN to_jsonb(r);
END $$;

-- A full refund made in Stripe revokes the appointment, even if it is not booked yet.
CREATE OR REPLACE FUNCTION aura_call_refund(p_intent text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r aura_call_purchases;
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_intent IS NULL OR p_intent !~ '^pi_[A-Za-z0-9]+$' THEN RAISE EXCEPTION 'Référence invalide'; END IF;
 INSERT INTO aura_call_refunds(stripe_payment_intent_id) VALUES(p_intent) ON CONFLICT DO NOTHING;
 SELECT * INTO r FROM aura_call_purchases WHERE stripe_payment_intent_id=p_intent FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('matched',false); END IF;
 UPDATE aura_call_purchases SET status='refunded' WHERE id=r.id;
 UPDATE aura_call_slots SET available=false WHERE id IN (SELECT slot_id FROM aura_call_bookings WHERE purchase_id=r.id AND status='booked');
 UPDATE aura_call_bookings SET status='cancelled',updated_at=now() WHERE purchase_id=r.id AND status='booked';
 RETURN jsonb_build_object('matched',true);
END $$;

CREATE TABLE IF NOT EXISTS aura_call_mail (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL UNIQUE,
 kind text NOT NULL CHECK(kind IN ('purchase','booking','cancelled')),
 audience text NOT NULL CHECK(audience IN ('customer','aura')),
 purchase_id uuid NOT NULL REFERENCES aura_call_purchases(id), booking_id uuid REFERENCES aura_call_bookings(id),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','processing','sent','failed')),
 attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid, lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE aura_call_mail ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON aura_call_mail FROM anon,authenticated;
GRANT ALL ON aura_call_mail TO service_role;
CREATE OR REPLACE FUNCTION aura_call_queue_mail()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE k text;
BEGIN
 IF TG_TABLE_NAME='aura_call_purchases' THEN
  IF NEW.status='refunded' THEN RETURN NEW; END IF;
  INSERT INTO aura_call_mail(event_key,kind,audience,purchase_id)
  VALUES('purchase:'||NEW.id,'purchase','customer',NEW.id) ON CONFLICT DO NOTHING;
 ELSE
  IF TG_OP='INSERT' THEN k:='booking';
  ELSIF NEW.status='cancelled' AND OLD.status<>'cancelled' THEN k:='cancelled';
  ELSE RETURN NEW; END IF;
  INSERT INTO aura_call_mail(event_key,kind,audience,purchase_id,booking_id)
   VALUES(k||':'||NEW.id||':customer',k,'customer',NEW.purchase_id,NEW.id),
         (k||':'||NEW.id||':aura',k,'aura',NEW.purchase_id,NEW.id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS aura_call_purchase_notice ON aura_call_purchases;
CREATE TRIGGER aura_call_purchase_notice AFTER INSERT ON aura_call_purchases FOR EACH ROW EXECUTE FUNCTION aura_call_queue_mail();
DROP TRIGGER IF EXISTS aura_call_booking_notice ON aura_call_bookings;
CREATE TRIGGER aura_call_booking_notice AFTER INSERT OR UPDATE ON aura_call_bookings FOR EACH ROW EXECUTE FUNCTION aura_call_queue_mail();
CREATE OR REPLACE FUNCTION aura_call_mail_claim()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r aura_call_mail;
BEGIN
 SELECT * INTO r FROM aura_call_mail
 WHERE (state='queued' AND next_attempt_at<=now()) OR (state='processing' AND lease_until<now())
 ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE aura_call_mail SET state='processing',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
 WHERE id=r.id RETURNING * INTO r;
 RETURN to_jsonb(r);
END $$;
CREATE OR REPLACE FUNCTION aura_call_mail_finish(p_id uuid,p_token uuid,p_success boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 UPDATE aura_call_mail SET state=CASE WHEN p_success THEN 'sent' WHEN attempts>=8 THEN 'failed' ELSE 'queued' END,
 next_attempt_at=now()+interval '5 minutes',lease_until=NULL,lease_token=NULL
 WHERE id=p_id AND lease_token=p_token AND state='processing';
END $$;

-- Read snapshots avoid losing paid rights or upcoming appointments to REST row limits.
CREATE OR REPLACE FUNCTION aura_call_customer_snapshot(p_user uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 SELECT jsonb_build_object(
  'available',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at) FROM (
   SELECT id,user_id,status,amount_cents,created_at FROM aura_call_purchases p WHERE user_id=p_user AND status='paid'
    AND NOT EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.purchase_id=p.id AND b.status IN ('booked','completed'))
  ) p),'[]'::jsonb),
  'purchases',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC) FROM (
   SELECT id,user_id,status,amount_cents,created_at FROM aura_call_purchases WHERE user_id=p_user
  ) p),'[]'::jsonb),
  'bookings',COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC) FROM (
   SELECT b.id,b.purchase_id,b.slot_id,b.phone,b.status,b.created_at,b.updated_at,
    jsonb_build_object('id',s.id,'starts_at',s.starts_at,'ends_at',s.ends_at,'available',s.available) AS slot
   FROM aura_call_bookings b JOIN aura_call_purchases p ON p.id=b.purchase_id JOIN aura_call_slots s ON s.id=b.slot_id
   WHERE p.user_id=p_user
  ) b),'[]'::jsonb)
 );
$$;
CREATE OR REPLACE FUNCTION aura_call_admin_snapshot()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 SELECT jsonb_build_object(
  'enabled',COALESCE((SELECT enabled FROM aura_call_settings WHERE id=true),false),
  'slots',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.starts_at) FROM (
   SELECT id,starts_at,ends_at,available FROM aura_call_slots s
   WHERE starts_at>=now()-interval '7 days' OR EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.slot_id=s.id AND b.status='booked')
  ) s),'[]'::jsonb),
  'bookings',COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC) FROM (
   SELECT b.id,b.purchase_id,b.slot_id,b.phone,b.status,b.created_at,b.updated_at,
    jsonb_build_object('id',u.id,'name',u.name,'email',u.email) AS customer
   FROM aura_call_bookings b JOIN aura_call_purchases p ON p.id=b.purchase_id JOIN users u ON u.id=p.user_id
   WHERE b.status='booked' OR b.created_at>=now()-interval '7 days'
  ) b),'[]'::jsonb),
  'awaiting_booking',(SELECT count(*) FROM aura_call_purchases p WHERE status='paid'
   AND NOT EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.purchase_id=p.id AND b.status IN ('booked','completed'))),
  'failed_emails',(SELECT count(*) FROM aura_call_mail WHERE state='failed')
 );
$$;
REVOKE ALL ON FUNCTION aura_call_customer_snapshot(uuid),aura_call_admin_snapshot() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION aura_call_customer_snapshot(uuid),aura_call_admin_snapshot() TO service_role;
REVOKE ALL ON FUNCTION aura_call_queue_mail(),aura_call_mail_claim(),aura_call_mail_finish(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION aura_call_mail_claim(),aura_call_mail_finish(uuid,uuid,boolean) TO service_role;
REVOKE ALL ON FUNCTION aura_call_available_slots(),aura_call_refund(text),aura_call_settings_set(boolean),aura_call_purchase(text,uuid,integer,text),aura_call_slot_add(timestamptz,integer),aura_call_slot_set(uuid,boolean),aura_call_book(uuid,uuid,uuid,text,boolean),aura_call_booking_set(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION aura_call_available_slots(),aura_call_refund(text),aura_call_settings_set(boolean),aura_call_purchase(text,uuid,integer,text),aura_call_slot_add(timestamptz,integer),aura_call_slot_set(uuid,boolean),aura_call_book(uuid,uuid,uuid,text,boolean),aura_call_booking_set(uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
