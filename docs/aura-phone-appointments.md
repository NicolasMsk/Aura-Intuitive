# Appel avec Aura — 30 minutes, 70 €

## Parcours

- La landing page présente l'offre dans le hero et dans la section `#appel-aura`.
- `/appel` utilise les comptes existants. L'inscription ou la connexion depuis
  cette page ramène au parcours d'appel, sans déclencher de paiement automatique.
- Une session Stripe Checkout facture exactement 7 000 centimes, une seule fois.
  Le navigateur ne choisit ni le prix, ni la durée.
- Le webhook vérifié ou le retour Stripe crédite un appel après paiement confirmé.
  Le même paiement ne peut créer qu'un seul droit de réservation.
- La cliente choisit ensuite un créneau, son numéro et confirme qu'elle accepte
  les appels masqués. Les horaires clients sont affichés à l'heure de Paris.
- Le compte affiche le rendez-vous ou l'appel encore à réserver, et son achat
  dans le journal. Recharger la page conserve les données.
- Aura appelle personnellement. Le masquage se configure sur son téléphone.
  Aucun appel Twilio ni agent vocal n'est lancé par ce service.

Les créneaux commencent au moins une heure après la réservation et durent
exactement 30 minutes. Aura peut ouvrir jusqu'à 16 créneaux consécutifs à la fois,
entre une heure et un an à l'avance, puis fermer ou rouvrir les créneaux libres.
Le contrôle des chevauchements et de la disponibilité est transactionnel.
Si les derniers créneaux disparaissent entre paiement et réservation, l'appel
réglé reste disponible sans nouveau paiement.

## Gestion par Aura

`Administration → Appels sur rendez-vous` ouvre `/appels-admin`.
La session administrateur existante protège toutes les données personnelles.

1. Ajouter des créneaux. Le formulaire précise l'heure de l'appareil utilisé ;
   les dates enregistrées sont en UTC et le planning s'affiche à l'heure de Paris.
2. Ouvrir les réservations. Le service est fermé par défaut à l'installation,
   sans disponibilités inventées.
3. Retrouver la cliente, l'horaire et le numéro dans « Vos prochains appels ».
4. Activer le masquage sur le téléphone, appeler, puis marquer l'appel effectué.

Fermer les réservations masque les nouveaux achats et bloque les nouvelles
réservations. Les paiements déjà engagés restent crédités s'ils aboutissent ;
les rendez-vous confirmés restent à assurer. Fermer un créneau réservé exige
d'annuler d'abord son rendez-vous. Cette annulation ferme l'ancien créneau et
rend l'appel réglé à nouveau réservable, sans remboursement automatique.
Le déplacement est géré par Aura : elle annule, ouvre un nouvel horaire et la
cliente le choisit. Aucune pénalité ni règle d'absence n'est appliquée automatiquement.

Un remboursement intégral réalisé dans Stripe révoque le droit à réserver et
annule un rendez-vous encore prévu. Les remboursements partiels restent à gérer
avec Aura ; ils ne révoquent pas automatiquement la réservation.

## Mise en ligne

1. Appliquer `migrations/20261214_aura_calls.sql` sur la base existante contenant
   `users`. La migration ajoute ses propres tables et fonctions ; elle ne touche
   pas aux soldes, messages ou consultations existants. Une seconde exécution
   conserve les données et le statut du service.
   Puis appliquer `migrations/20261217_sos_aura_offers.sql` (SOS Aura : 30 € sans
   voyance ou 70 € avec voyance). Tant qu'elle n'est pas passée, le serveur ne
   vend que la formule à 70 €. À relancer si la migration du 14/12 est relancée.
2. Déployer le serveur et les fichiers publics ensemble.
3. Vérifier que le webhook Stripe existant `/api/webhook` reçoit :
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `charge.refunded`. Les événements d'appels ne passent jamais par l'ancien
   traitement des consultations par e-mail.
4. Vérifier `APP_URL` (origine publique exacte), `EMAIL_FROM`, les clés Stripe,
   Supabase et Resend déjà utilisées par le site.
5. Si nécessaire, définir `AURA_CALL_NOTIFY_EMAIL`. Le destinataire par défaut
   est l'adresse de Sarah déjà utilisée par le site pour Aura.
6. Vérifier un rendez-vous en environnement Stripe de test, puis ouvrir les
   réservations depuis l'admin après saisie des vraies disponibilités.

Les boutons ne lancent aucun paiement quand le service est fermé ou qu'il n'y a
pas de créneau libre. Une erreur de base bloque l'achat et la réservation.
Les achats d'appels sont distincts des packs de minutes de chat et des crédits
de consultations par e-mail.

## Persistance et notifications

Tables : `aura_call_settings`, `aura_call_slots`, `aura_call_purchases`,
`aura_call_bookings`, `aura_call_mail`, `aura_call_refunds`. La RLS est activée, sans politique donnant
accès aux clientes directement. Le serveur restreint les lectures à leur compte.
Les mutations SQL ne sont exécutables que par `service_role`.

Le même verrou de transaction protège création, réouverture, réservation,
annulation et remboursement. Des index uniques empêchent de dépenser deux fois
un paiement et de réserver deux fois un créneau. Un remboursement reçu avant
le webhook d'achat est mémorisé et empêche de créer un crédit utilisable.
Rejouer la même réservation
rend le rendez-vous existant.

Les confirmations et annulations sont ajoutées à une file durable dans la même
transaction que le rendez-vous. Le worker Resend utilise un bail de cinq minutes
et une clé d'idempotence par notification. Après huit échecs, l'admin affiche une
action pour retenter les e-mails. Un échec d'e-mail n'annule jamais une réservation.
Les notifications devenues obsolètes sont écartées. Aucun texte de consultation,
numéro ou secret n'est inscrit dans les logs applicatifs.

Les conditions de vente de l'appel sont acceptées avant Checkout. Une case
distincte recueille la demande expresse d'exécution à la date choisie et la
reconnaissance de la perte du droit de rétractation une fois le service entièrement
fourni, si celui-ci intervient avant la fin du délai applicable. Cet accord est
horodaté en base et rappelé dans l'e-mail de confirmation. Les CGV et la description
des données transmises à Resend ont été adaptées à l'appel.

## Vérification

```sh
npm ci
npm run build
node scripts/test-calls.cjs
```

Ce test utilise PostgreSQL embarqué (PGlite), des comptes fictifs, un faux Stripe
et un faux service d'e-mail. Il couvre authentification, origine, prix, paiement
en attente, rejouement du paiement, propriété de l'achat, concurrence sur un
créneau, consentements, chevauchements, annulation, remboursement, migration
réexécutée, notifications et changement d'heure à Paris. Aucun paiement, e-mail
ou appel réel n'est émis.

Pour une prévisualisation isolée : `node scripts/test-calls.cjs --serve`.
Le port temporaire est affiché. Cette commande n'utilise ni clés ni base de
production. Les routes de paiement fictif n'existent que dans le script de test.

Références : [Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create),
[idempotence Resend](https://resend.com/docs/dashboard/emails/idempotency-keys),
[L221-25](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000044563179),
[L221-28](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000044563170).
