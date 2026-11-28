# Compte obligatoire, nouveaux prix du chat, e-mail « Laura vous a répondu »

Décisions validées avec l'utilisateur :
- Compte obligatoire pour tout achat (consultations et chat) sur le site FR. Le site EN reste inchangé.
- E-mail de réponse FR : notification seule (« Laura vous a répondu »), sans la réponse, avec un bouton vers l'espace.
- Pas d'e-mail pour les réponses du chat.
- Historique dans le compte : consultations (question + réponse) et conversations de chat complètes.
- Prix du chat : 5 min = 4 € (0,80 €/min), 10 min = 7 € (0,70 €/min), 20 min = 12 € (0,60 €/min).

## Tâches
- [ ] Migration : prix `minutes_5/10/20` → 400/700/1200.
- [ ] Compte : `?offre=<package>` → paiement direct si connecté, sinon inscription/connexion puis paiement enchaîné.
- [ ] Compte : `GET /api/account/chats/:id` (messages d'une conversation du compte) + affichage dans le journal.
- [ ] Compte : `?reponse=<id>` ouvre la consultation dans le journal.
- [ ] Rattachement des anciennes consultations (sans compte) : lien signé envoyé par e-mail (preuve de possession de l'adresse), `POST /claim-request` + `POST /claim`.
- [ ] E-mail de réponse FR → notification ; consultation sans compte → lien de rattachement.
- [ ] `/api/submit` (webhook retardé) : garder `user_id` depuis les métadonnées Stripe.
- [ ] Chat : connexion obligatoire côté client, plus de paiement invité ; prix et textes mis à jour.
- [ ] Accueil : boutons d'achat → `/compte?offre=…`, section « Chat en direct » avec les 3 packs, bouton connexion visible.
- [ ] Lanceur de chat : « dès 0,60 € / min ».
- [ ] Tests : SQL, smoke API, UX chat, captures compte + accueil.
