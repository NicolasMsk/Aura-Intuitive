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

`--sample` effectue un appel Grok puis une synthese ElevenLabs et consomme les credits correspondants. Le texte est une demonstration fictive, sans donnee de cliente. La voix provisoire est Marie Alice, francaise ; `VOICE_TEST_VOICE_ID` permet d'en choisir une autre accessible au compte. Le modele de voix est `eleven_flash_v2_5` ; Grok est configurable via `VOICE_TEST_GROK_MODEL`, avec `grok-4.5` par defaut. Les sorties sont `output/voice-test/sample.mp3` et `output/voice-test/sample.json` ; ne pas les ajouter au depot.

Le JSON conserve les mesures de temps de la generation texte complete, des premiers octets de synthese et du telechargement complet, ainsi que l'usage effectivement retourne par xAI. Le premier octet ne mesure pas le premier son entendu. La mesure n'inclut ni transcription, ni reseau telephonique, ni lecture par un telephone. Le cout total reste inconnu tant que toutes les composantes ne sont pas mesurees. Une erreur Grok, une reponse tronquee ou une voix absente bloque la synthese. Les erreurs ne recopient jamais les corps de reponse des fournisseurs ou les cles.

Les identifiants sont lus depuis `.env` puis `.env.local` ; les variables du processus sont prioritaires. `.env.local` est ignore par Git. Aucun secret n'est inscrit dans ce document ou les scripts. La cle API Twilio et son secret permettent les appels REST ; le `TWILIO_AUTH_TOKEN` du compte, different du secret de cle API, sera necessaire pour valider les signatures des futurs appels entrants.

## Raccordement telephonique restant

Au 11 decembre 2026, la lecture du compte montre un compte actif de type Trial et aucun numero vocal attribue dans la liste API. La documentation actuelle du nouvel essai Twilio bloque `<Stream>` et `<ConversationRelay>`. Elle permet certaines demonstrations limitees avec `<Gather>`/`<Play>`, qui ne valident pas notre architecture audio en continu. L'ancien conseil generique selon lequel un compte d'essai suffirait pour ce test temps reel ne s'applique donc pas a cette restriction.

Pour le test telephonique en continu, il reste a activer un compte complet et a disposer d'un numero vocal compatible. L'utilisateur doit effectuer les etapes de facturation et, le cas echeant, d'identification dans la console Twilio. Aucune mise a niveau payante ou acquisition de numero n'est executee automatiquement. Il faudra ensuite preparer et tester le pont audio, ses webhooks signes, une restriction au numero du testeur et une limite de duree. Le numero MSV n'a pas ete modifie.

Sources : [essai Voice et verbes bloques](https://www.twilio.com/docs/usage/trials/try-out-voice), [mise a niveau](https://www.twilio.com/docs/usage/tutorials/how-to-use-your-free-trial-account), [streaming ElevenLabs](https://elevenlabs.io/docs/eleven-api/guides/how-to/websockets/realtime-tts).

## Verification realisee

Le 11 decembre 2026 : acces Twilio et ElevenLabs confirmes, modele `grok-4.5` confirme par la liste API xAI. Un extrait reel Grok -> ElevenLabs a ete genere : environ 2,25 s pour la reponse texte, puis 1,28 s jusqu'aux premiers octets audio ; environ 3,53 s au total avant ces octets, hors reconnaissance et telephonie. Une seule mesure ne suffit pas a estimer la latence habituelle d'un appel. Cinq tests sans reseau verifies : erreurs sans fuite de contenu fournisseur, detection du compte Trial et des routages existants, absence d'appel sans credentials, blocage de la synthese sur texte tronque et erreur TTS sans fuite de contenu.

## Comparaison de voix plus douces

Le 11 decembre 2026, trois extraits supplementaires ont ete generes avec `scripts/compare-voices.cjs --generate` : Ophelie, Nathalie et Lola. Le modele `eleven_v4_turbo` a ete confirme dans la liste API du compte. Tous les extraits utilisent le meme texte, la meme stabilite (0,4) et la meme similarite (0,65), sans balise de style ni modification artificielle de vitesse. L'accueil parle de l'assistante vocale d'Aura, invite la personne a prendre son temps et lui demande ce qui l'amene, au lieu de demander quelle fonctionnalite tester.

Les trois fichiers MP3 et leurs metadonnees se trouvent dans `output/voice-test/soft-voices/`. Les reponses API ont bien un contenu audio non vide. Les premiers octets ont ete recus en environ 1,10 s pour Ophelie, 0,36 s pour Nathalie et 0,74 s pour Lola. Ce sont des mesures uniques du service de synthese, sans Grok, transcription, mise en relation ni lecture telephonique. Elles ne constituent pas un classement des performances ou de la qualite sonore.

La preference subjective de douceur et de naturel reste a confirmer par l'utilisateur en ecoutant les fichiers. Le choix de voix du premier script n'est pas modifie automatiquement. Ce comparatif ne consomme aucun appel Grok et ne touche pas a la configuration MSV/Twilio. Il consomme les credits ElevenLabs correspondant aux trois generations lorsqu'il est lance avec `--generate` ; sans cette option, il affiche seulement son usage. Syntaxe Node verifiee et trois generations API reussies.

[Guide des modeles et de leur expressivite](https://elevenlabs.io/docs/overview/capabilities/text-to-speech).
