# Museum P2P — « Débranchez le serveur ! »

> **Nuit de l'Info 2026 · Défi AXOPEN · Équipe X-Men**
> Espace collaboratif pair-à-pair intégré au musée virtuel de l'équipe : les joueurs d'une même salle échangent directement de navigateur à navigateur, sans serveur applicatif pour relayer leurs données.

| | Lien |
|---|---|
| **Application officielle** (musée + back-end d'authentification intégré) | https://defit-xmen.netlify.app/ |
| **Démo technique P2P** (tester la logique « sans serveur ») | https://debranchezleserver.netlify.app/ |

---

## Sommaire

1. [Présentation](#1-présentation)
2. [Ce qui transite en P2P… et ce qui ne transite pas](#2-ce-qui-transite-en-p2p-et-ce-qui-ne-transite-pas)
3. [Architecture](#3-architecture)
4. [Choix techniques pour le P2P](#4-choix-techniques-pour-le-p2p)
5. [Le back-end : réduit au minimum et justifié](#5-le-back-end--réduit-au-minimum-et-justifié)
6. [Sécurité et confiance entre pairs](#6-sécurité-et-confiance-entre-pairs)
7. [Conformité aux règles du défi](#7-conformité-aux-règles-du-défi)
8. [Déploiement](#8-déploiement)
9. [Lancer le projet en local](#9-lancer-le-projet-en-local)
10. [Vérifier soi-même que les données ne passent pas par le serveur](#10-vérifier-soi-même-que-les-données-ne-passent-pas-par-le-serveur)
11. [Limites connues](#11-limites-connues)
12. [Équipe](#12-équipe)

---

## 1. Présentation

### Contexte
Les applications collaboratives reposent habituellement sur un serveur
central qui reçoit, stocke et redistribue chaque échange. Le défi
AXOPEN propose l'inverse : **faire passer les échanges entre
utilisateurs directement de pair à pair**, et réduire le back-end au
strict nécessaire.

### Problématique
> Comment permettre à plusieurs joueurs présents dans une même salle virtuelle de communiquer et de partager leurs découvertes **directement entre eux**, tout en garantissant un **historique commun, synchronisé et fiable** — sans serveur applicatif central ?

### Ce que fait Museum P2P
Le musée virtuel est organisé en **salles de 2 à 4 participants**.
Chaque salle dispose d'un **espace d'échange partagé** (messages,
découvertes, contributions) :

- les participants s'envoient leurs contributions **directement entre
navigateurs** (WebRTC) ;
- chaque salle possède un **document partagé** qui conserve
l'historique et se synchronise automatiquement entre les pairs ;
- ce document est **conservé localement** dans chaque navigateur : il
reste consultable hors ligne ;
- les contributions sont **signées numériquement** : un pair ne peut
pas se faire passer pour un autre.

### Fonctionnalités principales

| Fonctionnalité | Description |
|---|---|
| Comptes | Création de compte, connexion, déconnexion (seul usage du back-end) |
| Salles | Rejoindre une salle de 2 à 4 joueurs et voir qui est connecté |
| Échanges P2P | Messages et contributions transmis directement entre navigateurs |
| Synchronisation | Document partagé fusionné automatiquement entre les pairs (CRDT) |
| Documents volumineux | Fichiers découpés en blocs, répliqués et distribués entre les pairs |
| Persistance locale | Historique stocké dans le navigateur (IndexedDB), disponible hors ligne |
| Vérification | Identités et signatures contrôlées localement par chaque pair |

---

## 2. Ce qui transite en P2P… et ce qui ne transite pas

C'est la question centrale du défi, nous y répondons explicitement :

| Donnée | Chemin | Passe par notre serveur ? |
|---|---|---|
| Messages, contributions, document partagé de la salle | Navigateur ⇄ Navigateur (WebRTC DataChannel) | **Non** |
| Blocs des documents volumineux | Navigateur ⇄ Navigateur (téléchargement bloc par bloc depuis les pairs qui les possèdent) | **Non** |
| Rattrapage d'un pair qui rejoint la salle | Navigateur ⇄ Navigateur (échange différentiel Yjs) | **Non** |
| Identité signée d'un joueur (« carte d'identité ») | Navigateur ⇄ Navigateur, vérifiée localement | **Non** |
| Signalisation (se trouver dans une salle) | Navigateur → brokers MQTT publics → Navigateur | Non (infrastructure publique, aucune donnée de salle) |
| Découverte de l'adresse publique (NAT) | Navigateur → serveur STUN public | Non (aucune donnée applicative) |
| Création de compte / connexion | Navigateur → API d'authentification | **Oui — et uniquement cela** |

> **Résumé :** le serveur sait *qui* a un compte. Il ne voit **jamais** *ce que* les joueurs s'échangent.

---

## 3. Architecture

```mermaid
flowchart TB
    subgraph Salle["Salle du musée (2 à 4 joueurs)"]
        A["Navigateur A<br/>Yjs + IndexedDB"]
        B["Navigateur B<br/>Yjs + IndexedDB"]
        C["Navigateur C<br/>Yjs + IndexedDB"]
        A <-->|"WebRTC · données de la salle"| B
        A <-->|"WebRTC"| C
        B <-->|"WebRTC"| C
    end

    MQTT[("Brokers MQTT publics<br/>signalisation uniquement")]
    STUN[("Serveurs STUN publics<br/>traversée NAT")]
    API["API d'authentification<br/>Express · Render"]
    DB[("Turso<br/>SQLite hébergé · comptes")]

    A -. "se trouver" .-> MQTT
    B -. "se trouver" .-> MQTT
    C -. "se trouver" .-> MQTT
    A -. "adresse publique" .-> STUN
    A -. "connexion uniquement" .-> API
    API --- DB
```

- **Traits pleins** : données collaboratives, exclusivement entre navigateurs.
- **Pointillés** : services d'infrastructure, qui aident à établir la
connexion ou à s'authentifier, mais ne relaient **aucune** donnée de
la salle.

Le système se compose de trois éléments :

1. **Le réseau P2P** — les navigateurs des joueurs, qui échangent,
stockent et vérifient les données.
2. **L'infrastructure de connexion** — brokers MQTT et STUN publics,
fournis par l'écosystème de la bibliothèque, pour permettre aux pairs
de se trouver.
3. **Le serveur d'authentification** — gestion des comptes et
délivrance d'identités signées.

---

## 4. Choix techniques pour le P2P

### 4.1 Transport : WebRTC via **Trystero** (stratégie MQTT)

| Besoin | Choix | Pourquoi |
|---|---|---|
| Connexion directe entre navigateurs | **WebRTC DataChannels** | Standard natif des navigateurs, chiffré (DTLS), sans plugin |
| Mise en relation des pairs | **Trystero** `@trystero-p2p/mqtt` | Établit les connexions WebRTC **sans serveur de signalisation à héberger** : la signalisation passe par des brokers MQTT publics |
| Salles | `joinRoom(appId, roomId)` | Une salle du musée = une room Trystero, isolée des autres |

**Alternatives écartées :**

| Option | Raison du rejet |
|---|---|
| WebSocket + serveur Node | Le serveur relaierait toutes les données : contraire au défi |
| PeerJS | Nécessite un PeerServer à héberger ou un serveur public tiers |
| libp2p | Plus lourd, nécessite des nœuds d'amorçage ou de relais |
| Gun.js | Ses « relais » sont en pratique des serveurs qui stockent les données |
| BroadcastChannel | Limité à un seul navigateur sur une seule machine |

### 4.2 Synchronisation : **Yjs** (CRDT)

Plusieurs joueurs peuvent écrire **au même moment**, éventuellement
hors ligne. Nous utilisons **Yjs**, une implémentation de **CRDT**
(*Conflict-free Replicated Data Types*) :

- les modifications **fusionnent automatiquement** et convergent vers
le **même état chez tous les pairs**, quel que soit l'ordre de
réception ;
- aucune autorité centrale n'est nécessaire pour arbitrer les conflits ;
- **synchronisation différentielle** : un pair qui rejoint la salle
annonce ce qu'il possède déjà (*state vector*) et ne reçoit **que ce
qui lui manque**, au lieu du document complet.

### 4.3 Persistance locale : **y-indexeddb**

Chaque navigateur conserve sa copie du document dans **IndexedDB** :

- l'historique reste consultable **après fermeture de la page** et
**hors ligne** ;
- au retour en ligne, Yjs fusionne automatiquement les modifications
faites entre-temps ;
- chaque visiteur devient une **copie supplémentaire** du document
pour les autres pairs.

### 4.4 Infrastructure de connexion (autorisée par le défi)

| Service | Rôle | Données de la salle ? |
|---|---|---|
| Brokers MQTT publics | Signalisation : échanger les offres WebRTC pour se trouver | Non |
| Serveurs STUN publics | Découvrir l'adresse publique derrière un NAT | Non |
| Serveur TURN *(optionnel, si configuré)* | Relais chiffré de secours quand la connexion directe est impossible (NAT strict) | Transit chiffré de bout en bout, illisible par le relais |

### 4.5 Documents volumineux : découpage en blocs et distribution entre pairs

Diffuser un fichier volumineux (PDF, image, vidéo) dans le document partagé obligerait **chaque** pair à en stocker et à en recevoir une copie complète. Nous appliquons plutôt un principe proche de BitTorrent :

1. **Découpage** — à l'envoi, le fichier est découpé en **blocs de 256 Ko** (un PDF de 10 Mo donne environ 40 blocs).
2. **Empreinte** — chaque bloc reçoit une **empreinte cryptographique** (hash) calculée à partir de son contenu exact.
3. **Fiche catalogue** — seule une petite fiche est partagée avec tout le monde via Yjs : titre, résumé, type, taille et **liste ordonnée des empreintes**. Le fichier lui-même n'est **pas** copié chez tous les pairs.
4. **Réplication** — les blocs sont conservés dans le navigateur de l'auteur, puis répliqués chez d'autres pairs, avec un objectif de **3 copies par bloc** pour survivre au départ d'un participant.
5. **Téléchargement distribué** — à l'ouverture d'un document, le navigateur demande aux pairs en ligne « qui possède ces blocs ? », puis télécharge chaque bloc manquant **depuis le pair qui le détient**, plusieurs à la fois, avec une barre de progression.
6. **Vérification d'intégrité** — chaque bloc reçu est comparé à son empreinte. Un bloc altéré ou corrompu est **rejeté** et redemandé à un autre pair.
7. **Reconstitution** — les blocs sont réassemblés dans l'ordre et le document s'affiche.
8. **Effet réseau** — le lecteur conserve ensuite les blocs : il peut rouvrir le document hors ligne et devient à son tour une **source** pour les autres. Plus un document est consulté, plus il est disponible.

```mermaid
flowchart LR
    F["Fichier 10 Mo"] -->|"découpage 256 Ko"| C1["Bloc 1 · hash"]
    F --> C2["Bloc 2 · hash"]
    F --> C3["… Bloc 40 · hash"]
    C1 --> PA["Pair A"]
    C1 --> PB["Pair B"]
    C2 --> PB
    C2 --> PC["Pair C"]
    C3 --> PA
    C3 --> PC
    PA & PB & PC -->|"blocs vérifiés par hash"| R["Lecteur : réassemblage"]
```

> ⚠️ **Limite de disponibilité :** ce mécanisme ne fonctionne bien que lorsque **suffisamment de pairs sont en ligne**. Si aucun pair connecté ne possède un bloc nécessaire, le document ne peut pas être reconstitué : l'application l'indique et propose un bouton « Réessayer ». Avec peu de participants (salles de 2 à 4 joueurs), l'objectif de 3 copies par bloc n'est pas toujours atteignable, et un document peut devenir indisponible quand son auteur et ses lecteurs sont hors ligne. Voir [§11](#11-limites-connues).


---

## 5. Le back-end : réduit au minimum et justifié

### Pourquoi un back-end ?
Sur une signalisation publique, **n'importe qui peut rejoindre une
salle et prétendre être n'importe qui**. Sans tiers de confiance,
impossible de garantir qu'un message signé « Alice » vient bien
d'Alice.

Le back-end résout **uniquement ce problème d'identité**. Il ne voit
jamais les échanges.

### Ce qu'il fait / ne fait pas

| ✅ Il fait | ❌ Il ne fait pas |
|---|---|
| Créer un compte, connecter un utilisateur | Recevoir, stocker ou relayer des messages |
| Délivrer une **identité signée** (jeton JWT ES256) | Synchroniser les salles |
| Publier sa **clé publique** (`/.well-known/jwks.json`) | Servir d'intermédiaire entre joueurs |

### API

| Méthode | Route | Rôle |
|---|---|---|
| `GET` | `/health` | État du service |
| `GET` | `/.well-known/jwks.json` | Clé publique pour vérifier les identités |
| `POST` | `/api/auth/register` | Créer un compte |
| `POST` | `/api/auth/login` | Se connecter |
| `GET` | `/api/auth/me` | Profil de l'utilisateur connecté |

### Choix techniques du back-end

| Élément | Choix | Justification |
|---|---|---|
| Framework | **Express 5** (Node.js) | Léger, 5 dépendances d'exécution |
| Base de données | **SQLite**, hébergé sur **Turso** en production | Une seule table `users` ; même code en local (fichier) et en ligne (`libsql://`) ; persistant malgré le disque éphémère de l'hébergeur |
| Mots de passe | `scrypt` natif de Node.js | Aucun module natif à compiler |
| Jetons | **JWT ES256** (asymétrique) via `jose` | Le serveur signe avec sa clé privée ; **chaque navigateur vérifie avec la clé publique, sans rappeler le serveur** |
| Protection | Limitation de débit, CORS restreint, corps limité à 4 Ko | Surface d'attaque minimale |

> **Point clé :** si l'API est arrêtée, le P2P continue de fonctionner. Les échanges se synchronisent toujours et les identités déjà délivrées restent vérifiables localement ; seules les **nouvelles connexions** sont impossibles.

---

## 6. Sécurité et confiance entre pairs

Toute donnée reçue d'un pair est considérée comme **non fiable** et
vérifiée **localement**.

1. **Clé de session** — à la connexion, le navigateur génère une paire
de clés ECDSA P-256. La clé privée **ne quitte jamais** le navigateur
; seule la clé publique est envoyée au serveur.
2. **Carte d'identité signée** — le serveur renvoie un JWT qui lie le
nom d'utilisateur à cette clé publique (claim `cnf.jwk`, RFC 7800).
3. **Signature des contributions** — chaque contribution est signée
avec la clé privée de session et accompagnée de la carte d'identité.
4. **Vérification par chaque pair** — à la réception, chaque
navigateur vérifie :
   - que la carte a bien été émise par notre serveur (clé publique
JWKS, conservée en cache) ;
   - que la carte correspond bien à l'auteur annoncé ;
   - que la signature provient bien de la clé de cet auteur.

   Toute donnée invalide est **ignorée**.
5. **Conséquences** — impossible d'usurper le nom d'un autre joueur,
de modifier sa contribution, ou de réutiliser un jeton copié depuis le
document partagé (il faudrait aussi la clé privée).

Un visiteur non connecté peut **consulter** ; il faut un compte pour
**contribuer**.

---

## 7. Conformité aux règles du défi

| Règle | Notre implémentation |
|---|---|
| Hébergement statique autorisé | Front-end React/Vite compilé en fichiers statiques, hébergé sur **Netlify** |
| Back-end réduit au minimum et justifié | Authentification uniquement — voir [§5](#5-le-back-end--réduit-au-minimum-et-justifié) |
| Signalisation, STUN/TURN, relais publics autorisés | Brokers MQTT publics (Trystero) et STUN publics |
| **Obligatoire** : partie collaborative en P2P | Messages et document partagé échangés via WebRTC entre navigateurs |
| **Obligatoire** : le back-end ne relaie pas les échanges | Aucune route de l'API ne reçoit ni ne transmet de donnée de salle ; vérifiable dans l'onglet Réseau ([§10](#10-vérifier-soi-même-que-les-données-ne-passent-pas-par-le-serveur)) |

---

## 8. Déploiement

| Composant | Hébergeur | Détails |
|---|---|---|
| Front-end | **Netlify** | Build Vite statique ; variable `VITE_API_URL` = URL de l'API |
| API d'authentification | **Render** (offre gratuite) | Dossier `server/` (*Root Directory*) ; démarrage `npm start` ; santé sur `/health` |
| Base de données | **Turso** (offre gratuite) | SQLite hébergé : seuls les comptes y sont stockés |
| Code source | **GitHub** | Suivi de versions et travail collaboratif |

### Variables d'environnement de l'API

| Variable | Rôle |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | URL Turso (`libsql://…`) ; `file:./data/museum.db` en local |
| `DATABASE_AUTH_TOKEN` | Jeton Turso |
| `JWT_PRIVATE_KEY` | Clé de signature ES256 (générée par `npm run keygen`) — **secrète, jamais commitée** |
| `CORS_ORIGINS` | Origines front-end autorisées (URL Netlify) |

---

## 9. Lancer le projet en local

**Prérequis :** Node.js 22+.

```bash
# 1. API d'authentification
cd server
cp .env.example .env        # valeurs par défaut suffisantes en local
npm install
npm run dev                 # http://localhost:8787
npm test                    # tests automatisés de l'API

# 2. Front-end (autre terminal, à la racine)
npm install
npm run dev                 # http://localhost:5173
```

**Tester le P2P :** ouvrez l'application dans **deux profils de
navigateur différents** (ou deux appareils), rejoignez la même salle
et envoyez un message : il apparaît chez l'autre pair en temps réel.

---

## 10. Vérifier soi-même que les données ne passent pas par le serveur

1. Ouvrir l'application dans deux navigateurs et rejoindre la même salle.
2. Ouvrir les **DevTools → onglet Réseau** sur l'un d'eux.
3. Envoyer des messages et contribuer au document partagé.
4. **Constat :** aucune requête n'est envoyée à l'API (`onrender.com`)
pendant les échanges ; seuls les appels de connexion y apparaissent.
5. **Test ultime :** arrêter l'API. Les joueurs déjà connectés
continuent d'échanger et de se synchroniser.

## 11. Limites connues

Nous les assumons, car elles sont inhérentes au P2P :

| Limite | Explication | Atténuation |
|---|---|---|
| **Disponibilité des pairs** | Si personne n'est en ligne, un nouveau visiteur ne peut rien recevoir | Copie locale IndexedDB ; chaque lecteur devient une copie supplémentaire |
| **Disponibilité des documents volumineux** | Les blocs d'un fichier ne sont stockés que chez certains pairs : sans pair en ligne détenant un bloc, le document ne peut pas être reconstitué. Le mécanisme suppose **beaucoup de pairs connectés** | Réplication cible de 3 copies par bloc ; chaque lecteur devient une source ; bouton « Réessayer » |
| **Persistance** | Aucune copie « de référence » : si tous les navigateurs effacent leurs données, l'historique est perdu | Réplication naturelle entre les pairs |
| **Réseaux restrictifs (NAT strict, Wi-Fi d'entreprise)** | La connexion directe WebRTC peut échouer | Serveur TURN de secours ; partage de connexion mobile pour la démonstration |
| **Infrastructure de connexion** | Les brokers MQTT et STUN publics n'ont pas de garantie de service | Liste de brokers configurable ; possibilité d'auto-héberger la signalisation |
| **Métadonnées visibles** | Les brokers publics voient les identifiants de salle et les adresses réseau (jamais le contenu) | Identifiants de salle non devinables |
| **Modération** | Pas d'autorité centrale pour supprimer un contenu abusif | Contributions signées, donc attribuables ; signalement à prévoir |
| **Dépendance au compte** | Contribuer nécessite une identité délivrée par l'API | Les identités déjà délivrées restent valides si l'API est indisponible |

> **Notre position :** l'architecture est **décentralisée pour les données**, pas **sans aucune infrastructure**. Deux navigateurs ne peuvent pas se trouver sans un point de rendez-vous initial ; après cette mise en relation, les données circulent directement entre eux.

---

## 12. Équipe

**X-Men**
Nuit de l'Info 2026 · du 3 au 4 décembre 2026
