# Laura : attendre la demande de la cliente

Correction du 7 décembre 2026 pour le bot Python hébergé sur Scaleway (`/opt/vt-agent`). Ce projet n’a pas de dépôt Git local : le correctif est conservé ici dans [le patch avec ses tests](patches/2026-12-07-laura-wait-client.patch).

Une relance après silence pouvait partir dès l’accueil, avant tout message client, et réutiliser les sujets d’une ancienne consultation. La boucle ne lance plus de relance avant une demande dans la consultation actuelle. Le générateur applique le même contrôle avant tout appel LLM, y compris s’il est appelé directement.

Pendant l’accueil et les simples salutations, les anciens sujets et l’instruction de reprendre la consultation précédente ne sont plus injectés dans le contexte. Le statut d’habituée et le choix tu/vous restent disponibles. La mémoire n’est ni effacée ni modifiée ; elle redevient accessible quand la demande est posée. Les consignes précisent qu’un souvenir ne constitue jamais une nouvelle question.

Validation : 100 tests Python réussis, dont attente de deux minutes sans message, question tardive, salutation avec anciens sujets masqués, conservation de l’adresse et rétablissement du contexte après la demande. Les relances destinées à compléter une lecture annoncée après une vraie demande restent couvertes par les tests.

Déploiement : sauvegarde des quatre fichiers avant installation, contrôle de leurs empreintes, reconstruction de l’image `agent`, redémarrage de l’agent uniquement après vérification de la pause et de l’absence de consultation. Le fichier `control.json`, les historiques et les données de clientèle ne sont pas modifiés. Ancienne image conservée sous `vt-agent-agent:before-wait-client-20261207`.

Déployé le 7 décembre 2026 à 12 h 30 (Paris). Vérification dans le conteneur redémarré : aucun appel LLM avant demande, mémoire masquée à l’accueil puis accessible après une question. La pause manuelle existante est conservée et aucune consultation n’est ouverte. Sauvegarde des sources : `/opt/vt-agent/backups/wait-client-20261207-122946`.
