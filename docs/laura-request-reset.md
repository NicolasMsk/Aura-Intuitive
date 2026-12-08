# Demandes successives après une fin de consultation

Le [patch Python](patches/2026-12-08-laura-request-reset.patch) corrige le retour à l'accueil et donne la priorité à l'acceptation d'une demande. Il complète les corrections précédentes de disponibilité.

## Constat du 8 décembre 2026

La consultation s'est terminée normalement à 12 h 43 min 57 (Paris), après épuisement des crédits. Le bouton de fin a ramené le navigateur à l'accueil à 12 h 43 min 59. Le code déclenchait ensuite une navigation supplémentaire vers ce même accueil. Une capture à 12 h 45 confirme une nouvelle demande manquée à 12 h 44. Aucun événement Python d'acceptation n'est enregistré pour cette deuxième demande. L'IA était active pendant l'incident ; la pause de contrôle est postérieure, à 12 h 56 min 24.

Le rechargement supplémentaire crée une fenêtre susceptible de perdre une notification, mais les diagnostics disponibles ne prouvent pas l'instant exact d'affichage de cette demande. Une autre fragilité confirmée est le chargement de l'historique avant l'acceptation : il avait pris environ douze secondes sur la première demande. Ces constats ne permettent pas d'attribuer avec certitude la demande manquée à une seule cause.

## Comportement corrigé

- Fermer la fenêtre de fin, conserver l'accueil si le site y a déjà ramené le navigateur. Revenir à l'accueil uniquement si nécessaire, après vérification de l'absence de nouvelle demande ou de chat actif.
- Accepter la demande avant de charger l'historique. Charger ensuite cet historique avec un budget réduit à cinq secondes ; un échec ne fait pas abandonner le chat accepté.
- Borner les clics d'acceptation et confirmer le passage au chat sans fenêtre de fin. Tolérer les variations d'espacement dans la notification.
- Fermer une notification connue de demande expirée dès la boucle d'attente, sans attendre la vérification périodique. Une pause humaine ou une nouvelle demande empêche cette intervention.
- Journaliser les débuts/fins de navigation et les changements de notifications du navigateur, y compris les apparitions brèves. L'observateur DOM est passif et limité à cinquante événements en mémoire ; il conserve uniquement le libellé de notification, pas la page complète. Son échec ne bloque pas le bot. Les captures restent dans le stockage privé existant.

Les protections contre l'interruption d'un chat et la priorité humaine sont conservées. Aucune relance du service ne doit être effectuée pendant une consultation. Le déploiement ne modifie pas le fichier de contrôle humain, les données SQLite ni les identifiants.

## Validation

Suite Python : 172 tests réussis avant l'ajout de la fermeture immédiate des notifications expirées. Cette dernière est validée séparément avec les tests affectés, dont quatre nouveaux cas couvrant attente, pause, chat actif et demande entrante.

Le [scénario Chromium reproductible](tests/laura-request-reset-browser.py) utilise uniquement une page fictive, sans connexion au compte ni appel LLM. Il vérifie trois acceptations successives de la même cliente fictive, une relance immédiate et une relance différée après fin par crédits insuffisants, aucune navigation supplémentaire quand l'accueil est déjà ouvert, la détection d'une notification fugace et la fermeture d'une notification expirée au repos. Il peut être exécuté avec le code Python corrigé dans le chemin d'import et Playwright/Chromium installés. Les tests navigateur ont été réalisés dans un conteneur sans réseau.

Les simulations ne remplacent pas la prochaine observation réelle. Celle-ci devra se limiter à lire les journaux et captures, sans clic ni redémarrage pendant le chat.

Déployé le 8 décembre 2026 à 13 h 29 (Paris), après contrôle d'un accueil récent sans consultation ni demande visible. Seul le service `agent` a été redémarré. La vérification après démarrage confirme la nouvelle image, un accueil disponible, aucune consultation et aucun défaut de disponibilité. Le fichier de contrôle humain est inchangé : IA en pause ; le statut de la plateforme observé après redémarrage est « Hors Ligne ». Aucune réactivation automatique n'a été effectuée.

Résultats finaux : 172 tests dans la suite complète, puis 41 tests ciblés après le dernier ajout, tous réussis ; scénario Chromium complet réussi. Sauvegarde sources : `/opt/vt-agent/backups/request-reset-20261208-132641`. Image précédente conservée sous `vt-agent-agent:before-request-reset-20261208` ; image déployée : `sha256:c33a803996ed4c1516fe99c7ebb1ef7e7ade729a2a7fa254f23d3f7869241135`.
