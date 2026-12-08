# Laura : vrais exemples, bulles et tutoiement

Changement du 8 décembre 2026 sur le bot Python de Voyance Tchat (`/opt/vt-agent`). Le code est conservé dans [le patch](patches/2026-12-08-laura-style.patch) ; la persona et ses exemples sont des données du serveur, versionnées dans la page `/persona`.

## Exemples de conversation

Les neuf conversations d'exemple inventées sont remplacées par huit extraits de vraies consultations de Laura. Ses messages sont gardés mot pour mot, avec le nombre exact de bulles de chaque réponse. Les prénoms, dates, métiers, lieux et détails reconnaissables sont changés ; les messages des clientes sont raccourcis et rendus non identifiables. Sont écartés les passages contraires à ses limites (grossesse, date de divorce, détails sur la vie de Laura, cartes hors de sa liste). Chaque extrait indique s'il est au vouvoiement ou au tutoiement, sans mélange.

Les extraits ne sont pas dans Git : ils restent dans `data/persona` sur le serveur. Ils font 12 800 caractères contre 29 400 auparavant.

## Nombre de bulles

Dans ses vraies consultations, Laura répond à un message de cliente par une seule bulle dans 47 % des cas, deux dans 30 %, trois dans 14 %. Après une question courte, c'est une bulle dans 37 % des cas et deux dans 35 %. Le bot répondait en trois bulles dans 34 % des cas.

La consigne de réponse décrit maintenant ce rythme : une seule bulle le plus souvent, qui contient déjà son ressenti, deux quand il y a vraiment plus à dire, trois au plus pour une lecture complète. La persona ne demande plus « une idée par message ».

Mesure sur des conversations fictives avec le vrai modèle : une question simple après une lecture reçoit deux bulles au lieu de trois. Une seule bulle n'apparaît pas encore : le modèle garde une réponse suivie d'une précision. Aucune règle de code n'impose le nombre de bulles.

## Tutoiement et vouvoiement

Le bot tutoyait dès qu'un seul « tu », « toi », « ta » ou « tes » apparaissait dans un message de la cliente, citation comprise. Le 6 décembre, « c'est pas toi c'est moi », phrase d'un ex, a fait passer au tu une cliente qui vouvoyait ; le profil gardait ensuite ce tutoiement aux visites suivantes.

Règle actuelle :

- On compte comment la cliente s'adresse à Laura (« tu penses », « perçois-tu », « stp » contre « vous pensez », « pouvez-vous », « svp »), pas un mot isolé.
- Une fois le vous ou le tu employé dans la consultation, il est tenu jusqu'au bout. Seule bascule : du vous au tu quand la cliente tutoie franchement Laura. Jamais de retour au vous.
- D'une visite à l'autre, la forme employée par la vraie Laura dans ses consultations archivées passe en premier ; à défaut, leurs échanges récents.
- « vous deux » et « pour vous deux » ne comptent plus comme un vouvoiement dans une réponse qui tutoie.

Rejouée réponse par réponse sur 477 vraies conversations, la règle retrouve le choix de Laura 89 fois sur 100, contre 80 avec l'ancienne, sans aucun retour au vous. Sur les 25 clientes connues du bot, quatre profils changent et suivent tous désormais la forme de la vraie Laura.

## Validation et déploiement

177 tests Python réussis en conteneur sans réseau, dont un nouveau test du tutoiement (citation, bascule unique, pas de retour au vous, « vous deux », priorité de l'archive). Comparaison avant / après avec le vrai modèle sur cinq conversations fictives : aucun mélange tu / vous.

Déployé le 8 décembre 2026 à 18 h 04 (Paris), après vérification qu'aucune consultation n'était en cours. Seul le service `agent` a été redémarré ; le fichier de contrôle humain est inchangé et le statut est revenu « En Ligne » à 18 h 05. Persona activée à 18 h 05 (version `2026-12-08T17-05-40-972Z`) ; la version précédente `2026-12-08T10-51-06-024Z` reste disponible dans `/persona`.

Sauvegardes : sources et persona dans `/opt/vt-agent/backups/style-20261208-180330`, image précédente sous `vt-agent-agent:before-style-20261208`. Le conteneur `control` (page `/persona`) garde l'ancienne règle de tutoiement pour ses simulations jusqu'à sa prochaine reconstruction.
