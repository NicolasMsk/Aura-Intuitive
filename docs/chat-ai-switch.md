# Interrupteur de l’assistante du chat

Dans Admin → Conversations en direct, le statut d’Aura sur le site (En ligne, Occupée, Hors ligne) est séparé du statut de Grok (Allumé, Éteint).

« Éteindre Grok · je prends la main » arrête les réponses automatiques sur tout le chat. La consultation reste active et le temps continue selon les règles normales d’un échange humain. Aura peut répondre dans la zone de saisie. L’arrêt ne change pas sa disponibilité publique. Sur mobile, le même interrupteur est accessible dans la conversation.

« Allumer Grok » autorise les futures conversations automatiques. Les conversations déjà reprises restent à Aura ; elle peut rendre une conversation à l’assistante avec « Relancer le bot ». Le bouton général ne change pas le mode serveur : en mode brouillon, il active uniquement les propositions privées.

## Installation

Appliquer `migrations/20261207_chat_ai_switch.sql` après `20261130_manual_takeover.sql`, puis déployer le serveur et les fichiers publics ensemble. La migration ajoute `chat_presence.ai_enabled`, à `true` au premier passage pour conserver le comportement antérieur. Un nouveau passage préserve la valeur choisie. Aucun historique n’est supprimé. Ne pas réappliquer les anciennes migrations de contrôle après celle-ci, car elles remplaceraient les protections SQL.

La configuration `AI_MODE` reste nécessaire (`auto` pour les réponses automatiques, `draft` pour les brouillons). Sans cette migration, le nouveau serveur bloque les générations et indique que le statut est indisponible. L’interface ne prétend jamais que l’arrêt a réussi si la requête échoue.

L’état est partagé entre processus et conservé en base, indépendamment de l’ouverture de l’admin ou d’un redémarrage. L’arrêt prend un verrou sur la présence, invalide les générations des conversations non terminées et les attribue à Aura. Les RPC d’envoi, de fermeture et de démarrage automatiques prennent le même verrou avant celui de la conversation. Une bulle déjà envoyée peut avoir précédé la confirmation d’arrêt ; aucune bulle automatique ne peut être validée après celle-ci. Une requête modèle déjà partie peut se terminer chez le fournisseur, mais sa réponse est rejetée. Le rallumage ne réutilise jamais les générations d’avant l’arrêt.

## Vérification locale

```
npm run build
node scripts/test-chat-ux.cjs
node scripts/test-ai-control.cjs
node scripts/test-ai-switch.cjs
```

La migration peut aussi être exécutée sur un moteur PostgreSQL isolé en mémoire (aucun accès à Supabase) :

```
npm install --prefix output/pg-switch-test --no-save --ignore-scripts --package-lock=false @electric-sql/pglite
node scripts/test-ai-switch-sql.cjs
```

Ce test vérifie l’exécution réelle de la migration, sa réapplication, les transitions arrêt/marche, le rejet des anciennes générations, les envois humains et les droits des fonctions. Les tests ne simulent pas la concurrence de plusieurs connexions à Supabase ; les verrous doivent également être validés en environnement de test lors du déploiement.
