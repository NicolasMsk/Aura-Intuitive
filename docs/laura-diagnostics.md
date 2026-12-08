# Diagnostics locaux de Laura

Le [patch Python et ses tests](patches/2026-12-08-laura-diagnostics.patch) ajoute un enregistreur de diagnostic au bot Scaleway, sans service externe, sans appel LLM supplémentaire et sans migration des historiques SQLite. Il complète la télémétrie existante. Le projet Python voisin et `/opt/vt-agent` ne sont pas des dépôts Git : ce patch conserve les modifications versionnées ici.

## Données enregistrées

- Capture JPEG de la fenêtre du navigateur toutes les 20 secondes en chat, toutes les 120 secondes hors chat, lorsque la boucle fonctionne normalement.
- Captures supplémentaires demandées lors d'une erreur, d'un changement des messages ou de l'état du chat, d'une génération, d'une tentative d'envoi et d'une reprise humaine. Les demandes rapprochées sont regroupées avec un intervalle minimal de deux secondes.
- Texte visible, fenêtres superposées, messages interprétés par le parseur, modifications de bulles déjà lues, compteurs, réponses préparées et parties interrompues. Chaque capture a un fichier JSON associé et un identifiant d'exécution ; le contexte inclut l'identifiant de consultation et le pseudonyme lorsque disponibles.
- Journal des tentatives d'envoi et de leurs résultats. `delivery_confirmed=false` rappelle que le transport actuel ne vérifie pas l'accusé de réception du site : une pression sur Entrée ne prouve pas une livraison.
- Surveillance indépendante : après 60 secondes sans activité de la boucle, journal du blocage et piles des threads sans variables locales, puis événement de reprise. Les appels au navigateur restent dans leur thread Playwright : une génération ou une opération bloquante peut donc retarder les captures périodiques. Ce système n'est pas un enregistrement vidéo continu.

Les erreurs du diagnostic sont isolées pour ne pas arrêter une consultation. Aucun clic, message ou appel au modèle n'est déclenché par le diagnostic. La détection du chat, le parseur et le comportement de publication restent ceux du bot existant ; leurs anomalies deviennent observables.

## Stockage et accès

Sur Scaleway, accès administrateur SSH uniquement :

```text
/opt/vt-agent/data/diagnostics/events.jsonl
/opt/vt-agent/data/diagnostics/captures/*.jpg
/opt/vt-agent/data/diagnostics/captures/*.json
/opt/vt-agent/data/diagnostics/stacks.log
/opt/vt-agent/data/agent.log
```

Les captures et leur texte contiennent des données de consultation sensibles. Elles restent dans le volume privé du serveur ; aucun lien public ni nouvel accès dans l'admin Aura n'est créé. Les répertoires sont en mode 0700, les captures et métadonnées en 0600. Les pages de connexion, mots de passe et paiement reconnues sont exclues, les champs sensibles sont masqués dans les images, les paramètres d'URL sont retirés des métadonnées et les secrets configurés sont remplacés dans le journal structuré. Cela ne rend pas anonymes les conversations conservées.

Les couples image/métadonnées sont supprimés après sept jours ou lorsque leur volume dépasse 512 Mio, les plus anciens d'abord. Les fichiers d'événements tournent à 5 Mio avec cinq archives, et quotidiennement au changement de date UTC ; les archives âgées sont purgées. Les piles occupent environ 2 Mio au maximum. Le journal général tourne à 5 Mio avec cinq archives. La limite de 512 Mio concerne les captures et leurs métadonnées, pas l'ensemble des journaux ou la mémoire SQLite. La purge ne touche pas aux historiques ni aux fichiers extérieurs au répertoire de diagnostic.

Variables facultatives : `DIAGNOSTICS_ENABLED=false`, `DIAGNOSTICS_INTERVAL_SECONDS=20`, `DIAGNOSTICS_IDLE_SECONDS=120`, `DIAGNOSTICS_RETENTION_DAYS=7`, `DIAGNOSTICS_MAX_MB=512`. Les valeurs numériques sont bornées dans le code. Aucun changement de configuration n'est nécessaire pour les valeurs par défaut.

## Validation et activation

112 tests Python réussis, dont neuf nouveaux tests couvrant cadence, pages exclues, secrets, rotation et budget, capture indisponible, blocage/reprise, changement d'une bulle sans augmentation du nombre de messages, et isolation des erreurs du diagnostic.

Validation supplémentaire dans Chromium, en conteneur sans réseau, sans secrets et sans profil client : trois captures JPEG réelles d'une page fictive, dont une fenêtre superposée, avec vérification des métadonnées et inspection visuelle. Aucune conversation réelle n'a servi à ce test.

Sources installées avec sauvegarde et vérification des empreintes le 8 décembre 2026. Image `agent` reconstruite, ancienne image conservée sous `vt-agent-agent:before-diagnostics-20261208`. Sources précédentes : `/opt/vt-agent/backups/diagnostics-20261208-043546`.

**Activation en attente : le conteneur courant n'a pas été redémarré.** La consultation Teu est encore signalée comme reprise par une humaine et la pause est conservée. Confirmer sa fin avant le redémarrage du service `agent` uniquement. Ni le fichier `control.json`, ni les historiques, ni la consultation humaine n'ont été modifiés. Les captures régulières ne seront produites par le bot réel qu'après ce redémarrage.
