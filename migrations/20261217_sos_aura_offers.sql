-- SOS Aura: the phone call is sold in two formulas, same booking flow.
--   3000 cents: SOS Aura, sans voyance (écoute et échange)
--   7000 cents: SOS Aura, avec voyance (tirage de cartes, ressentis, prédictions)
-- Run after 20261214_aura_calls.sql. Deletes nothing; safe to run twice.
BEGIN;
ALTER TABLE aura_call_purchases DROP CONSTRAINT IF EXISTS aura_call_purchases_amount_cents_check;
ALTER TABLE aura_call_purchases DROP CONSTRAINT IF EXISTS aura_call_purchase_amount;
ALTER TABLE aura_call_purchases ADD CONSTRAINT aura_call_purchase_amount CHECK(amount_cents IN (3000,7000));

-- The server offers the 30 € formula only once this function exists.
CREATE OR REPLACE FUNCTION aura_call_offer_amounts()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT '[3000,7000]'::jsonb $$;

CREATE OR REPLACE FUNCTION aura_call_purchase(p_session text,p_user uuid,p_amount integer,p_intent text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r aura_call_purchases; inserted boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(714143002);
 IF p_session IS NULL OR p_session !~ '^cs_[A-Za-z0-9_]+$' OR p_amount IS NULL OR p_amount NOT IN (3000,7000) OR p_intent IS NULL OR p_intent !~ '^pi_[A-Za-z0-9]+$' THEN RAISE EXCEPTION 'Paiement invalide'; END IF;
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

-- Snapshots now carry the amount, so the customer and Aura see which formula each call is.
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
   SELECT b.id,b.purchase_id,b.slot_id,b.phone,b.status,b.created_at,b.updated_at,p.amount_cents,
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
   SELECT b.id,b.purchase_id,b.slot_id,b.phone,b.status,b.created_at,b.updated_at,p.amount_cents,
    jsonb_build_object('id',u.id,'name',u.name,'email',u.email) AS customer
   FROM aura_call_bookings b JOIN aura_call_purchases p ON p.id=b.purchase_id JOIN users u ON u.id=p.user_id
   WHERE b.status='booked' OR b.created_at>=now()-interval '7 days'
  ) b),'[]'::jsonb),
  'awaiting_booking',(SELECT count(*) FROM aura_call_purchases p WHERE status='paid'
   AND NOT EXISTS(SELECT 1 FROM aura_call_bookings b WHERE b.purchase_id=p.id AND b.status IN ('booked','completed'))),
  'failed_emails',(SELECT count(*) FROM aura_call_mail WHERE state='failed')
 );
$$;
REVOKE ALL ON FUNCTION aura_call_offer_amounts(),aura_call_purchase(text,uuid,integer,text),aura_call_customer_snapshot(uuid),aura_call_admin_snapshot() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION aura_call_offer_amounts(),aura_call_purchase(text,uuid,integer,text),aura_call_customer_snapshot(uuid),aura_call_admin_snapshot() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
