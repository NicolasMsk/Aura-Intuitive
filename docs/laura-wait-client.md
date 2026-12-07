# Laura : attendre la demande de la cliente

Correction du 7 décembre 2026 pour le bot Python hébergé sur Scaleway (`/opt/vt-agent`). Ce projet n’a pas de dépôt Git local : le correctif est conservé ici dans [le patch avec ses tests](patches/2026-12-07-laura-wait-client.patch).

Une relance après silence pouvait partir dès l’accueil, avant tout message client, et réutiliser les sujets d’une ancienne consultation. La boucle ne lance plus de relance avant une demande dans la consultation actuelle. Le générateur applique le même contrôle avant tout appel LLM, y compris s’il est appelé directement.

Pendant l’accueil et les simples salutations, les anciens sujets et l’instruction de reprendre la consultation précédente ne sont plus injectés dans le contexte. Le statut d’habituée et le choix tu/vous restent disponibles. La mémoire n’est ni effacée ni modifiée ; elle redevient accessible quand la demande est posée. Les consignes précisent qu’un souvenir ne constitue jamais une nouvelle question.

Validation : 100 tests Python réussis, dont attente de deux minutes sans message, question tardive, salutation avec anciens sujets masqués, conservation de l’adresse et rétablissement du contexte après la demande. Les relances destinées à compléter une lecture annoncée après une vraie demande restent couvertes par les tests.

Déploiement : sauvegarde des quatre fichiers avant installation, contrôle de leurs empreintes, reconstruction de l’image `agent`, redémarrage de l’agent uniquement après vérification de la pause et de l’absence de consultation. Le fichier `control.json`, les historiques et les données de clientèle ne sont pas modifiés. Ancienne image conservée sous `vt-agent-agent:before-wait-client-20261207`.

Déployé le 7 décembre 2026 à 12 h 30 (Paris). Vérification dans le conteneur redémarré : aucun appel LLM avant demande, mémoire masquée à l’accueil puis accessible après une question. La pause manuelle existante est conservée et aucune consultation n’est ouverte. Sauvegarde des sources : `/opt/vt-agent/backups/wait-client-20261207-122946`.

## Salutations et politesses

Le [second correctif](patches/2026-12-07-laura-opening-smalltalk.patch) traite les messages complets d’accueil (« Bonjour », « Ça va ? », « Comment allez-vous ? », « Oui très bien merci et vous ? ») et les annonces sans sujet (« J’ai une question »). Leur point d’interrogation ne suffit plus à ouvrir une lecture ou à charger les anciens sujets.

Pendant cette phase, la réponse est limitée par le code à une seule invitation : « Je vous écoute, dites-moi ce qui vous amène » (ou son équivalent en tutoiement). Les politesses suivantes ne répètent pas cette invitation et aucun appel au modèle ne part pour ces messages. Une vraie question jointe à une salutation reste traitée normalement. Les contrôles portent sur les messages complets, afin de conserver « Bonjour, est-ce que Julien va revenir ? » comme demande.

103 tests réussis, avec simulation de plusieurs politesses suivies d’une question professionnelle et vérification des deux formes d’adresse. Image précédente conservée sous `vt-agent-agent:before-opening-guard-20261207`.

Version renforcée déployée le 7 décembre 2026 à 12 h 41 (Paris). Vérification réussie dans le conteneur redémarré : une seule invitation pendant les salutations et politesses, aucun appel au modèle pendant cette phase, puis réponse normale à une vraie demande. La pause manuelle reste conservée. Sources précédentes sauvegardées dans `/opt/vt-agent/backups/wait-client-20261207-124046`.
