# Org'atelier

Prototype full-stack pour gérer les présences, le pointage et les outils empruntés dans un atelier.

## Fonctionnalités

- **Planning des espaces** : Réserver les espaces bois et métal par demi-journée, avec trois personnes maximum par espace; les artisans peuvent réserver toute la journée en menuiserie ou métallerie si les créneaux du matin et de l’après-midi sont disponibles. Les administrateurs peuvent forcer un créneau complet, ce qui envoie un avertissement par courriel aux personnes déjà inscrites.
- **Pointage** : Les réservations du planning marquent automatiquement le compte inscrit comme présent; les demi-journées sont cumulées par période et deux demi-journées comptent pour un jour complet. Le pointage manuel reste disponible.
- **Export CSV** : Exporter le pointage mensuel avec le nombre de jours
- **Outils empruntés** : Tous les comptes partagent la liste, peuvent ajouter ou retirer des outils, et peuvent emprunter ou restituer leurs propres emprunts. Seul l’admin peut restituer l’emprunt d’un autre compte; retirer un outil ne supprime pas son emprunt en cours.

## Technologies

- **Frontend** : React 18 + TypeScript + TailwindCSS + Vite
- **Backend** : Express.js + TypeScript
- **Base de données** : SQLite (par défaut) ou PostgreSQL (`DATABASE_URL`)

## Installation

### Prérequis
- Node.js 18+
- npm 9+

### Installation

```bash
# Install dependencies for all workspaces
npm install

# This installs both frontend and backend dependencies
```

### Configuration des courriels

Copiez `.env.example` vers `.env`, puis renseignez les paramètres SMTP du fournisseur de courriel. Le fichier `.env` est ignoré par Git.

Pour une adresse OVHcloud **MX Plan** (accessible via Roundcube), configurez `SMTP_HOST=ssl0.ovh.net`, `SMTP_PORT=587` et `SMTP_SECURE=false` (STARTTLS). Utilisez l'adresse email OVH complète pour `SMTP_USER` et le mot de passe de cette boîte mail pour `SMTP_PASSWORD`. `SMTP_FROM` doit utiliser cette même adresse. Roundcube est l'interface webmail ; son URL n'est pas le serveur SMTP. Ne mettez jamais votre mot de passe dans le dépôt Git.

Les paramètres peuvent différer selon l'offre OVHcloud (par exemple Email Pro ou Hosted Exchange). Si vous n'avez pas une offre MX Plan ou si l'envoi échoue, vérifiez le nom du serveur SMTP sortant et les paramètres de sécurité dans l'espace client OVHcloud pour votre service.

- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` configurent l'envoi des courriels.
- `APP_BASE_URL` définit l'origine canonique (une seule URL) utilisée dans le lien de configuration du mot de passe.
- `FRONTEND_ORIGIN` définit l'origine autorisée (une seule URL) pour les requêtes avec session.
- `APP_DOMAIN` peut contenir plusieurs noms d'hôte séparés par des virgules pour Caddy; choisissez une seule origine canonique pour `APP_BASE_URL` et `FRONTEND_ORIGIN`.

Dans Render, ajoutez ces mêmes valeurs dans les variables d'environnement du service. Lors de la création d'un compte, l'admin ne choisit pas le mot de passe : un mot de passe temporaire et un lien à usage unique valable 24 heures sont envoyés par courriel.

### Configuration de la base de données

Sans `DATABASE_URL`, l'application utilise SQLite dans `backend/app.db`, ou dans le chemin indiqué par `DATABASE_PATH`. Pour utiliser PostgreSQL, définissez `DATABASE_URL` avec l'URL de connexion fournie par l'hébergeur; l'initialisation du schéma et `INITIAL_ACCOUNTS_JSON` fonctionnent avec les deux moteurs. Définissez `DATABASE_SSL=true` uniquement si le fournisseur exige TLS. Conservez l'URL de connexion dans les variables secrètes de l'hébergeur et non dans Git.

### Lancement en local

```bash
# Start both frontend (port 3000) and backend (port 3001) in dev mode
npm run dev

# Or run them separately:
# Terminal 1 - Backend
npm run dev --workspace=backend

# Terminal 2 - Frontend
npm run dev --workspace=frontend
```

### Compilation pour la production

```bash
npm run build
npm start
```

### Déploiement sur un VPS OVHcloud avec Docker

Pour cette application à faible trafic, un VPS d'entrée de gamme (2 vCores, 4 Go de RAM) suffit généralement; vous pourrez augmenter ses ressources plus tard. Choisissez une région en France, Ubuntu 24.04 LTS et une clé SSH. Le fichier `compose.yaml` lance l'application et Caddy : seul Caddy expose les ports web et gère automatiquement le HTTPS. La base SQLite et les certificats sont conservés dans des volumes Docker.

1. Faites pointer l'enregistrement DNS `A` du domaine vers l'adresse IPv4 du VPS. N'ajoutez un enregistrement `AAAA` que si IPv6 est configuré. Ne modifiez pas les enregistrements MX/TXT utilisés par les courriels.
2. Installez Docker Engine et le plugin Docker Compose en suivant le [guide OVHcloud](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/install-docker-on-vps/).
3. Récupérez le dépôt sur le VPS, puis copiez `.env.example` vers `.env`. Vérifiez `APP_DOMAIN`, `FRONTEND_ORIGIN` et `APP_BASE_URL`; configurez également les paramètres SMTP pour les courriels.
4. Pour initialiser une base neuve, configurez temporairement `INITIAL_ACCOUNTS_JSON` avec un seul compte admin et un mot de passe unique et robuste. Ne partagez pas ce secret et ne l'ajoutez pas au dépôt. Après le premier démarrage réussi, retirez cette variable de `.env`.
5. Depuis le dossier du dépôt, lancez :

   ```bash
   docker compose up -d --build
   docker compose logs -f orgatelier caddy
   ```

   Caddy pourra obtenir le certificat HTTPS une fois le DNS propagé et les ports 80 et 443 accessibles. L'application sera disponible sur `https://institutdetramayes.com`.

Les redéploiements utilisent `docker compose up -d --build` et conservent la base SQLite dans le volume `app_data`. Gardez des sauvegardes séparées de la base; une sauvegarde VPS ne remplace pas un test de restauration.

## File Structure

```
ResidentOrgApp/
├── frontend/                 # React app (Vite)
│   ├── src/
│   │   ├── components/      # React components
│   │   ├── context/         # User context
│   │   ├── api.ts           # API client
│   │   └── App.tsx          # Main app
│   ├── package.json
│   └── vite.config.ts
├── backend/                 # Express server
│   ├── src/
│   │   ├── db.ts            # SQLite setup
│   │   ├── routes.ts        # API routes
│   │   └── index.ts         # Express server
│   ├── package.json
│   └── tsconfig.json
├── shared/
│   └── types.ts             # Shared TypeScript types
└── package.json             # Monorepo root
```

## Comptes

Pour initialiser une nouvelle base vide, définissez temporairement `INITIAL_ACCOUNTS_JSON` dans l’environnement du serveur avec un tableau JSON contenant `firstName`, `lastName`, `email`, `password` et `role` (`admin`, `artisan` ou `institut`) pour chaque compte. Utilisez un gestionnaire de secrets ou les variables d’environnement de l’hébergeur; ne placez pas les mots de passe dans le dépôt. Après le premier démarrage réussi, retirez cette variable. Les comptes ne sont créés automatiquement que si la table des utilisateurs est vide.

Pour réinitialiser une base existante, définissez aussi `RESET_DATABASE_ONCE=true` dans l’environnement du service. Au démarrage, toutes les données de l’application seront supprimées et les comptes de `INITIAL_ACCOUNTS_JSON` seront recréés. La réinitialisation est enregistrée dans la base et ne se répète pas si le service redémarre avec ce paramètre encore activé. Après avoir vérifié le démarrage et les comptes, retirez `RESET_DATABASE_ONCE` et `INITIAL_ACCOUNTS_JSON` des variables d’environnement.

Sur Render, SQLite doit être placé sur un disque persistant pour conserver les comptes et les données entre les redémarrages et déploiements. Montez le disque sur `/var/data` et définissez `DATABASE_PATH=/var/data/app.db`. Sans disque persistant, les données SQLite peuvent être perdues lors d’un redémarrage ou déploiement.

## Points d'accès API

### Authentification et comptes
- `POST /api/auth/login` - Ouvrir une session
- `GET /api/auth/me` - Récupérer le compte connecté
- `POST /api/auth/logout` - Fermer la session
- `POST /api/auth/set-password` - Définir un nouveau mot de passe avec le lien reçu par courriel
- `PATCH /api/auth/profile` - Modifier la photo de profil
- `GET /api/admin/users` - Lister les comptes (admin)
- `POST /api/admin/users` - Créer un compte et envoyer son courriel de configuration (admin)
- `PATCH /api/admin/users/:id` - Modifier un compte (admin)
- `DELETE /api/admin/users/:id` - Supprimer un compte (admin)

### Planning des espaces
- `GET /api/planning?month=YYYY-MM` - Récupérer les jours et les inscriptions du mois
- `POST /api/planning/registrations` - Réserver un espace par demi-journée (institut/admin peuvent préciser le nombre de personnes)
- `PUT /api/planning/registrations/:id` - Modifier son commentaire
- `DELETE /api/planning/registrations/:id` - Se désinscrire

Chaque espace (bois ou métal) accueille au maximum trois personnes par demi-journée, en comptant les groupes.
Les administrateurs peuvent réserver toute la journée pour un groupe de 1 à 3 personnes et forcer les créneaux au-delà de cette limite. Lors d’une dérogation, ils peuvent garder les inscriptions existantes (les personnes concernées reçoivent un avertissement de dépassement de capacité) ou désinscrire des personnes précises (elles reçoivent un courriel d’annulation).

### Pointage
- `GET /api/attendance` - Récupérer le pointage
- `POST /api/attendance` - Enregistrer un pointage
- `GET /api/attendance/export/:month` - Exporter un CSV
- `GET /api/admin/attendance?month=YYYY-MM` - Résumé des jours complets de tous les artisans (admin)
- `GET /api/admin/attendance/export/:month` - Export CSV du nom complet et du nombre de jours (admin)

Pour le résumé admin, le pointage manuel compte comme un jour complet. Les demi-journées planifiées sont cumulées sur le mois; seules les paires complètes comptent dans le total.
- `GET /api/admin/attendance?month=YYYY-MM` - Sommaire mensuel de tous les artisans pour l'admin
- `GET /api/admin/attendance/export/:month` - Exporter les noms et jours complets des artisans (admin)

Le pointage manuel compte comme un jour complet dans le sommaire admin; les demi-journées planifiées sont arrondies à l’entier inférieur après cumul mensuel.

### Outils
- `GET /api/tools` - Récupérer tous les outils (tout compte connecté)
- `POST /api/tools` - Ajouter un outil (tout compte connecté)
- `DELETE /api/tools/:id` - Retirer un outil de la liste sans effacer son emprunt en cours (tout compte connecté)

### Emprunts d'outils
- `GET /api/tool-borrows` - Récupérer les emprunts en cours
- `POST /api/tool-borrows` - Emprunter un outil pour son propre compte
- `PUT /api/tool-borrows/:id/return` - Restituer son propre emprunt; l’admin peut aussi restituer l’emprunt d’un autre compte

## Notes
ajouter check lecture de mdp 