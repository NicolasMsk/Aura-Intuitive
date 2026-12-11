# Premier essai de voix Grok + ElevenLabs

Le script `scripts/voice-test.cjs` prepare le raccordement telephonique en verifiant les acces existants. Il ne contient pas encore de serveur de telephonie, ne passe aucun appel, ne reserve aucun numero et ne modifie aucun routage MSV/Twilio.

## Utilisation

Depuis la racine du depot :

```powershell
node scripts/voice-test.cjs
node scripts/voice-test.cjs --sample
node --test scripts/test-voice-test.cjs
```

La premiere commande effectue uniquement des lectures API : type et statut du compte Twilio, numeros vocaux (suffixe uniquement), presence de la configuration de signature des futurs webhooks, voix ElevenLabs disponibles. Une liste de plus de cent numeros est signalee sans pretendre qu'elle est exhaustive.

`--sample` effectue un appel Grok puis une synthese ElevenLabs et consomme les credits correspondants. Le texte est une demonstration fictive, sans donnee de cliente. La voix par defaut est Nathalie, francaise, choisie par l utilisateur ; `VOICE_TEST_VOICE_ID` permet d'en choisir une autre accessible au compte. Le modele de voix est `eleven_v4_turbo` (configurable via `VOICE_TEST_TTS_MODEL`) ; Grok est configurable via `VOICE_TEST_GROK_MODEL`, avec `grok-4.5` par defaut. Les sorties sont `output/voice-test/sample.mp3` et `output/voice-test/sample.json` ; ne pas les ajouter au depot.

Le JSON conserve les mesures de temps de la generation texte complete, des premiers octets de synthese et du telechargement complet, ainsi que l'usage effectivement retourne par xAI. Le premier octet ne mesure pas le premier son entendu. La mesure n'inclut ni transcription, ni reseau telephonique, ni lecture par un telephone. Le cout total reste inconnu tant que toutes les composantes ne sont pas mesurees. Une erreur Grok, une reponse tronquee ou une voix absente bloque la synthese. Les erreurs ne recopient jamais les corps de reponse des fournisseurs ou les cles.

Les identifiants sont lus depuis `.env` puis `.env.local` ; les variables du processus sont prioritaires. `.env.local` est ignore par Git. Aucun secret n'est inscrit dans ce document ou les scripts. La cle API Twilio et son secret permettent les appels REST ; le `TWILIO_AUTH_TOKEN` du compte, different du secret de cle API, sera necessaire pour valider les signatures des futurs appels entrants.

## Raccordement telephonique restant

Apres la recharge du 11 decembre 2026, la lecture API confirme un compte actif de type Full. La restriction Trial sur `<Stream>` et `<ConversationRelay>` est donc levee. Aucun numero vocal n'est encore attribue.

Des numeros francais compatibles voix sont proposes par l'API, avec une exigence d'adresse locale. Le compte ne contient encore aucune adresse ni aucun dossier reglementaire. L'utilisateur doit deposer les justificatifs directement dans Twilio, rubrique Phone Numbers > Regulatory Compliance > Bundles, pour la France et son statut reel (particulier ou entreprise). Aucun numero n'a ete achete ou reserve. Il manque aussi le numero personnel autorise a appeler le test et le `TWILIO_AUTH_TOKEN`, different du secret de cle API. Le numero MSV n'a pas ete modifie.

Source : [exigences Twilio pour les numeros francais](https://static0.twilio.com/en-us/guidelines/fr/regulatory).

Sources : [essai Voice et verbes bloques](https://www.twilio.com/docs/usage/trials/try-out-voice), [mise a niveau](https://www.twilio.com/docs/usage/tutorials/how-to-use-your-free-trial-account), [streaming ElevenLabs](https://elevenlabs.io/docs/eleven-api/guides/how-to/websockets/realtime-tts).

## Verification realisee

Le 11 decembre 2026 : acces Twilio et ElevenLabs confirmes, modele `grok-4.5` confirme par la liste API xAI. Un extrait reel Grok -> ElevenLabs a ete genere : environ 2,25 s pour la reponse texte, puis 1,28 s jusqu'aux premiers octets audio ; environ 3,53 s au total avant ces octets, hors reconnaissance et telephonie. Une seule mesure ne suffit pas a estimer la latence habituelle d'un appel. Cinq tests sans reseau verifies : erreurs sans fuite de contenu fournisseur, detection du compte Trial et des routages existants, absence d'appel sans credentials, blocage de la synthese sur texte tronque et erreur TTS sans fuite de contenu.

## Comparaison de voix plus douces

Le 11 decembre 2026, trois extraits supplementaires ont ete generes avec `scripts/compare-voices.cjs --generate` : Ophelie, Nathalie et Lola. Le modele `eleven_v4_turbo` a ete confirme dans la liste API du compte. Tous les extraits utilisent le meme texte, la meme stabilite (0,4) et la meme similarite (0,65), sans balise de style ni modification artificielle de vitesse. L'accueil parle de l'assistante vocale d'Aura, invite la personne a prendre son temps et lui demande ce qui l'amene, au lieu de demander quelle fonctionnalite tester.

Les trois fichiers MP3 et leurs metadonnees se trouvent dans `output/voice-test/soft-voices/`. Les reponses API ont bien un contenu audio non vide. Les premiers octets ont ete recus en environ 1,10 s pour Ophelie, 0,36 s pour Nathalie et 0,74 s pour Lola. Ce sont des mesures uniques du service de synthese, sans Grok, transcription, mise en relation ni lecture telephonique. Elles ne constituent pas un classement des performances ou de la qualite sonore.

La preference subjective de douceur et de naturel reste a confirmer par l'utilisateur en ecoutant les fichiers. Le choix de voix du premier script n'est pas modifie automatiquement. Ce comparatif ne consomme aucun appel Grok et ne touche pas a la configuration MSV/Twilio. Il consomme les credits ElevenLabs correspondant aux trois generations lorsqu'il est lance avec `--generate` ; sans cette option, il affiche seulement son usage. Syntaxe Node verifiee et trois generations API reussies.

[Guide des modeles et de leur expressivite](https://elevenlabs.io/docs/overview/capabilities/text-to-speech).


## Voix retenue et budget du premier appel

Nathalie a ete explicitement retenue par l utilisateur apres ecoute du comparatif. Le test utilise desormais cette voix avec Eleven v4 Turbo, stabilite 0,4 et similarite 0,65 ; les memes parametres sont enregistres dans la configuration locale. Les autres scripts et services de consultation ne sont pas modifies. Les parametres hors de l intervalle [0,1] sont refuses avant tout appel de generation.

Tarifs publics verifies le 11 decembre 2026, en USD, hors taxes, abonnement et hebergement et frais eventuels de l operateur du testeur :

- Reception sur un numero local francais Twilio : 0,0100 $/min, plus Media Streams 0,0044 $/min ; numero 1,35 $/mois.
- Scribe temps reel : 0,22 $/heure connectee, soit environ 0,00367 $/min.
- Eleven v4 Turbo : 0,04 $ pour 1 000 caracteres synthetises, selon la grille publique. Les credits du forfait sont deduits au taux du forfait ; la disponibilite des credits ne rend pas la consommation nulle.
- Grok 4.5, contexte court : 2 $/million de tokens entrants non caches, 0,30 $/million caches, 6 $/million sortants ; la facture depend du contexte renvoye, du raisonnement et du nombre de tours.

Exemple de budget estime, et non de cout mesure : 300 a 600 caracteres d IA par minute de conversation, cout Grok provisionne entre 0,005 et 0,03 $/min avec contexte court. La somme des postes variables est d environ 0,035 a 0,072 $/min. Une enveloppe indicative arrondie de 0,04 a 0,10 $/min donne 0,20 a 0,50 $ pour cinq minutes, 0,40 a 1 $ pour dix minutes, 0,80 a 2 $ pour vingt minutes. Cette enveloppe n est pas un plafond garanti ; le premier appel complet devra mesurer le cout reel et verifier le debit des credits pour la voix selectionnee. Ces montants supposent que le testeur appelle le numero Twilio, pas que Twilio appelle un mobile.

Sources : [Twilio France](https://www.twilio.com/en-us/voice/pricing/fr), [ElevenAPI](https://elevenlabs.io/pricing/api), [Grok](https://docs.grok.com/developers/pricing). Le compte Twilio est maintenant Full, sans numero vocal attribue ni Auth Token de webhook configure. Le numero de test, la configuration des webhooks et l'activation du service restent requis avant un veritable appel.


## Pont audio du test telephonique

`scripts/voice-bridge.cjs` est un service autonome, non importe et non lance par le site Aura ou le bot Laura. Il exige Node 24 pour la journalisation SQLite et `ws` (dependance declaree). Lancement de diagnostic sans connexion reseau :

```powershell
node scripts/voice-bridge.cjs --check
node --test scripts/test-voice-bridge.cjs scripts/test-voice-test.cjs
```

Pour le futur lancement effectif, configurer dans `.env.local` : `VOICE_TEST_ENABLED=true`, `VOICE_TEST_PUBLIC_URL=https://hote-du-test.example` (origine HTTPS sans chemin), `VOICE_TEST_ALLOWED_CALLER=+33...` (le testeur), `VOICE_TEST_PHONE_NUMBER=+33...` (numero Twilio), et le `TWILIO_AUTH_TOKEN` du compte. Le lancement `node scripts/voice-bridge.cjs --serve` refuse les configurations incompletes, le mode desactive et les comptes Trial. Aucun achat ou changement de compte n est effectue par le service.

Le service ecoute par defaut sur `127.0.0.1:3101` ; `VOICE_TEST_BIND_ADDRESS` permet une ecoute sur le reseau prive du conteneur. Il reste a le raccorder au proxy HTTPS supportant les WebSockets. Le numero Twilio utilisera un webhook POST `https://hote-du-test.example/voice-test/incoming`. Les requetes HTTP sont signees, liees au compte et limitees au numero appelant et au numero appele configures. Une autorisation ephemere a usage unique est emise pour le WebSocket, dont la signature est aussi controlee. Un seul appel est possible a la fois et le test est limite en dur a cinq minutes.

La transcription Scribe v2 Realtime recoit du mu-law 8 kHz, puis transmet les segments confirmes a Grok 4.5. Nathalie/Eleven v4 Turbo renvoie directement du mu-law 8 kHz a Twilio. Une parole detectee pendant une reponse annule les generations en cours et vide la file audio Twilio. Les retours tardifs d anciennes generations ne sont pas envoyes. Seuls les textes dont Twilio a confirme la lecture complete sont ajoutes a l historique des reponses. Les marques renvoyees apres vidage d une reponse interrompue sont ignorees.

Les evenements techniques et les metriques d usage Grok sont conserves dans `output/voice-test/runtime/metrics.sqlite3`. Aucun audio, numero de telephone ou transcript client n est enregistre par ce journal. L historique conversationnel de ce prototype reste en memoire, limite aux douze derniers messages, et disparait a la fermeture de l appel. Les premiers octets de synthese sont mesures depuis le segment transcrit confirme ; ce delai ne comprend pas toute la detection de fin de parole. Le cout total reel reste a confronter aux factures des services. Le prototype n integre pas encore de reprise humaine ou l identification du pont MSV ; il est reserve au premier test personnel avec annonce explicite d une assistante IA.

Validation : tests locaux de signature, filtrage des appels, interruptions, annulation de reponses obsoletes, confirmation de lecture, fermeture et reutilisation pour un nouvel appel. Un echange WebSocket complet avec fournisseurs simules a reussi. Le test `node scripts/test-voice-live.cjs --run` consomme les credits des fournisseurs avec une parole synthetique uniquement : Nathalie en mu-law -> vrai Scribe temps reel -> vrai Grok -> vraie synthese Nathalie. Il a reussi le 11 decembre 2026 ; la transcription etait correcte, Grok a repondu en environ 1,97 s et deux confirmations de lecture ont ete simulees. Cela valide les formats et les acces API, pas le transport d un appel reel. Le resultat local est dans `output/voice-test/live-integration.json`.

## Preparation Docker sur Scaleway

Les fichiers `deploy/voice-test/` definissent un service isole Node 24 : utilisateur non root, systeme de fichiers en lecture seule, volume SQLite, limite memoire, reseau Docker prive et aucun port publie. Le Dockerfile attend le contexte racine du depot ; pour un paquet autonome, copier aussi `package.json`, `package-lock.json`, `scripts/voice-bridge.cjs` et `scripts/voice-test.cjs`, en conservant le sous-dossier `scripts/`, puis placer les fichiers de deploiement a la racine du paquet. Le fichier `.env` reste externe a l'image et ignore par Git. Le dossier `data/` doit appartenir a l'UID 1000 avant lancement.

Le 11 decembre 2026, l'image a ete construite dans `/opt/aura-voice-test` sur Scaleway et le diagnostic sans reseau a fonctionne. Les seize tests locaux passent. Le service reste arrete, son fichier `.env` est vide et aucun routage Caddy n'a ete modifie. Les agents existants n'ont pas ete redemarres.

Le controle automatique d'autorisation a refuse le transfert des secrets Twilio, ElevenLabs et xAI vers ce serveur sans accord explicite de l'utilisateur pour cette destination. Aucun secret n'a ete transfere. Attendre cet accord avant de provisionner le fichier `.env` distant (mode 600). Une fois les identifiants, le numero de test et l'appelant autorise configures, demarrer seulement ce nouveau service, verifier sa sante, puis integrer le fragment Caddy dans le bloc HTTPS existant avant son routage general. Valider la configuration et recharger Caddy sans redemarrer les agents. Le fragment n'est pas un remplacement du Caddyfile existant.
