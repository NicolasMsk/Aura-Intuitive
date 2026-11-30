# Chat privé Laura — activation

## Prise de main d’Aura sur le bot (2026-11-30)

En mode `AI_MODE=auto`, ouvrir `/chat-admin` permet de suivre les réponses sans arrêter le bot. Pour une conversation active, **Prendre la main** arrête le bot et active la saisie manuelle. **Relancer le bot** rend la main à l’automatisation, avec l’historique complet. La consultation et le décompte se poursuivent sans réinitialiser le crédit. Les autres conversations ne sont pas modifiées. La fermeture de la console ne réactive pas automatiquement un bot qu’Aura a arrêté.

Avant de déployer ce correctif sur Railway, exécuter [20261130_manual_takeover.sql](../migrations/20261130_manual_takeover.sql) dans le SQL Editor du projet Supabase existant, après les migrations précédentes. Cette migration ajoute un numéro de génération par conversation et les fonctions de prise de main/envoi protégé. Elle invalide les anciennes réponses, y compris si Aura arrête puis relance rapidement le bot. Les fonctions sont réservées au rôle serveur. Un message manuel coupe également le bot dans la même transaction.

Validation locale : `npm run build`, `node scripts/test-chat-ux.cjs` et `node scripts/test-ai-control.cjs`. Les tests couvrent l’observation console ouverte, la prise de main, l’envoi manuel, la relance, l’échec d’une reprise, l’annulation du délai de frappe et l’isolation des conversations. Les tests de contrôle utilisent une base simulée ; la migration et les verrous doivent encore être vérifiés sur un environnement PostgreSQL de test. Vérifier également l’interface dans un navigateur avant la mise en production.

La migration est préparée dans le dépôt ; elle n’a pas été appliquée à Supabase pendant cette session. Les notes d’activation historiques ci-dessous décrivent les versions précédentes.

## Activation initiale

Le code utilise le serveur Express, Stripe et Supabase existants. Aucun nouveau service.

1. Exécuter migrations/20261127_live_chat.sql dans le projet Supabase existant (schema.sql doit déjà avoir été appliqué).
2. En environnement de test, configurer les clés Stripe de test et le webhook /api/webhook avec checkout.session.completed et checkout.session.async_payment_succeeded.
3. Définir CHAT_ENABLED=true ; APP_URL doit être l’URL canonique HTTPS sans slash final.
4. Compiler et déployer sur Railway selon le processus existant.
5. Se connecter sur /admin puis ouvrir /chat-admin. Cocher la disponibilité et garder cette page ouverte.
6. Tester le parcours sur /chat avec un autre navigateur : créer une conversation, payer 5 € en mode test, attendre l’acceptation de Laura, échanger puis mettre en pause.
7. Vérifier les scénarios ci-dessous avant d’activer les paiements réels.

## Fonctionnement

1 € par minute : achat de 5, 10 ou 20 minutes, décompte à la seconde à partir de l’acceptation de Laura. Un seul échange actif à la fois. Le temps restant reste attaché à la conversation. Aucun prélèvement supplémentaire automatique.

Actualisation des messages toutes les 5 secondes. La disponibilité publique expire après 30 secondes sans la page Laura. Les deux participants envoient un signal de présence. Après une coupure, le décompte est plafonné à 30 secondes après le dernier signal reçu ; l’état est régularisé lors de la prochaine requête. Le calcul utilise l’horloge PostgreSQL et des verrous transactionnels. Les rechargements Stripe sont idempotents par identifiant de session.

L’historique est stocké dans Supabase et consultable par Laura. Le client est reconnu par un cookie signé et HTTP-only (durée glissante : un an). Son accès est limité au même navigateur tant que le cookie existe. Effacer le cookie ou son expiration supprime cet accès, mais ne supprime ni les messages ni le crédit en base. Le secret CHAT_COOKIE_SECRET permet de garder les accès clients indépendants des changements du mot de passe administrateur ; le configurer avant activation et le conserver. Aucun compte client ni récupération par email dans cette version. Télécharger l’historique produit un fichier texte complet.

Le chat reste masqué sur la page d’accueil tant que CHAT_ENABLED n’est pas true ou Laura indisponible. /chat reste accessible pour consulter l’historique. /chat-admin utilise la connexion administrateur existante. Les tables activent RLS sans accès public ; seuls le serveur et ses RPC service_role peuvent y accéder.

## Vérifications avant production

- Paiement test réussi : crédit accordé une seule fois, même en renvoyant le webhook et en rechargeant le retour Stripe.
- Paiement annulé ou non payé : aucun crédit ; aucun crédit via un lien de paiement des consultations email.
- Autre navigateur : refus d’accès aux conversations, paiements et messages du premier visiteur.
- Acceptation sans crédit, client absent, ou deuxième conversation active : refus.
- Temps en attente et en pause : aucun décompte ; aucun solde négatif à l’épuisement.
- Déconnexion de chaque participant : pause avec un maximum de 30 secondes de décompte après le dernier signal.
- Fermeture de Laura : bouton public masqué après expiration de sa présence.
- Réenvoi d’un message avec le même request_id : un seul enregistrement.
- Long historique : messages précédents et téléchargement complet.
- Mobile : navigation, clavier, défilement et formulaires.

## Interface et vérification UX

Le bouton de la page d’accueil ouvre une fenêtre modale sur le site (plein écran sur mobile). Le client peut aussi ouvrir /chat directement. Fermer une conversation active demande une pause au serveur avant de fermer la fenêtre ; si la pause échoue, la fenêtre reste ouverte et affiche une erreur.

Le crédit est visible en permanence ; le choix de durée et le paiement sont repliables. L’historique est repliable sur mobile. Les brouillons sont conservés dans le sessionStorage de l’onglet et ne sont effacés de la zone de saisie qu’après confirmation d’envoi. Sur ordinateur, Entrée envoie et Maj + Entrée ajoute une ligne ; sur mobile, le bouton Envoyer conserve le clavier multiligne.

Exécuter les tests d’interaction avec : node scripts/test-chat-ux.cjs. Ils simulent les réponses de l’API et vérifient sept scénarios ; ils ne remplacent pas les tests Supabase/Stripe ni une vérification visuelle dans un navigateur.

Migration appliquée le 2026-11-27 via l’API de gestion Supabase : les quatre tables existent avec RLS activé, chat_action et chat_credit sont exécutables uniquement par service_role, chat_presence contient sa ligne initiale. Vérifié : HTTP 200 avec la clé serveur, aucune ligne visible avec la clé publique.

## État de validation

Compilation des types TypeScript, analyse syntaxique JavaScript et sept scénarios UX vérifiés localement. Le navigateur automatisé est indisponible (service_info timeout), donc le rendu et les interactions sur un appareil réel restent à vérifier. Parcours navigateur et paiements Stripe de bout en bout à valider dans l’environnement de test ; aucune activation ni publication en production effectuée.
