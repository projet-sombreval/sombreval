"use strict";

/* Le navigateur ne connaît aucune règle du jeu.
 *
 * Il fait trois choses : demander son écran au serveur une fois par seconde,
 * l'afficher, et renvoyer ce que le joueur a cliqué. Tout ce qui raconte
 * l'histoire (noms des rôles, textes, couleurs) vient du serveur, qui le lit
 * dans regles/. Ne restent ici que les mots de l'interface — « Entrer »,
 * « Copier » —, les mêmes dans les trois univers.
 */

const RYTHME = 1000;              // millisecondes entre deux demandes
const EVENEMENTS_AFFICHES = 5;    // longueur du journal à l'écran

const etat = {
  partie: null,
  jeton: null,
  pseudo: "",
  univers: [],
  tailles: { tailles: [8], par_defaut: 8 },
  boucle: null,
  vue: null,      // la dernière vue reçue, pour redessiner sans attendre le serveur
  carte: null,    // le numéro du joueur dont la carte est ouverte
};

/* ------------------------------------------------------------------ outils */

function dessiner(html, ecranNomme = "") {
  const ecran = document.getElementById("ecran");
  // Deux marques, deux portées : la CLASSE habille la boîte, l'ATTRIBUT sur
  // <body> habille la page entière (son fond, l'ombre de ses bords). Sans
  // elles, la feuille d'un écran se poserait sur tous les autres — l'écran
  // des portes y mettrait son « L O A D I N G » partout.
  ecran.className = ecranNomme ? `ecran ecran-${ecranNomme}` : "ecran";
  document.body.dataset.ecran = ecranNomme;
  ecran.innerHTML = html;
}

function echapper(texte) {
  // Un pseudonyme est écrit par un joueur : on ne le pose jamais tel quel
  // dans la page, sinon on pourrait y glisser du code.
  const boite = document.createElement("div");
  boite.textContent = texte;
  return boite.innerHTML;
}

function remplir(modele, valeur, trou = "{numero}") {
  return modele.replace(trou, valeur);
}

// Un texte de l'univers, échappé, et SIGNALÉ s'il n'est pas encore écrit.
//
// Le serveur dit lesquels viennent des valeurs d'attente (`a_ecrire`) : on ne
// compare donc aucune chaîne, et changer le mot « à écrire » dans
// regles/defauts.yaml ne casse rien ici.
function texteEcrit(vue, cle, valeur, trou) {
  let rendu = vue.univers.textes[cle];
  if (valeur !== undefined) rendu = remplir(rendu, valeur, trou);
  return signale(vue, "textes." + cle, echapper(rendu));
}

// Le même signal pour une clé hors de `textes` (la présentation du monde).
// `chemin` est le nom que le serveur donne dans `a_ecrire`.
function signale(vue, chemin, rendu) {
  return (vue.univers.a_ecrire || []).includes(chemin)
    ? `<span class="a-ecrire">${rendu}</span>`
    : rendu;
}

function signaler(texte) {
  const message = document.getElementById("message");
  message.textContent = texte;
  message.hidden = !texte;
}

async function demander(url, options) {
  const reponse = await fetch(url, options);
  const donnees = await reponse.json();
  if (!reponse.ok) {
    throw new Error(donnees.erreur || "Le serveur a refusé.");
  }
  signaler("");
  return donnees;
}

function lire(url) {
  return demander(url);
}

function poster(url, corps) {
  return demander(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corps),
  });
}

function appliquerLesCouleurs(couleurs) {
  // Les couleurs de l'univers deviennent les variables de la feuille de style.
  for (const nom in couleurs || {}) {
    document.documentElement.style.setProperty("--" + nom, couleurs[nom]);
  }
}

/* ------------------------------------------------------- avant la partie */

async function demarrer() {
  try {
    etat.univers = await lire("/api/univers");
    etat.tailles = await lire("/api/tailles");
  } catch (souci) {
    signaler(souci.message);
    return;
  }
  appliquerLesCouleurs(premierUnivers().couleurs);

  etat.partie = new URLSearchParams(window.location.search).get("partie");
  etat.jeton = etat.partie && sessionStorage.getItem("jeton:" + etat.partie);

  if (etat.partie && etat.jeton) {
    lancerLaBoucle();
  } else {
    ecranConnexion();
  }
}

function premierUnivers() {
  return etat.univers.find((univers) => univers.disponible) || {};
}

function ecranConnexion() {
  // L'écran écrit par la classe (ecrans/connexion.html). Il ne nomme AUCUN
  // monde, et c'est voulu : à cet instant, aucun n'est encore choisi.
  dessiner(`
    <h1 class="titre">Sombreval</h1>
    <p class="accroche">Trois mondes. Une nuit.</p>

    <form class="entree" onsubmit="entrer(); return false;">
      <label for="pseudo">Ton pseudo</label>
      <input id="pseudo" name="pseudo" type="text"
             maxlength="20" autocomplete="off" placeholder="Ex. Corneille">

      <p class="aide">De 3 à 20 signes.</p>

      <button type="submit">Entrer</button>
    </form>

    <p class="pied">${etat.partie
      ? "On t'a invité à une partie — choisis ton nom."
      : "Partie privée — sur invitation."}</p>
  `, "connexion");
  document.getElementById("pseudo").focus();
}

async function entrer() {
  const pseudo = document.getElementById("pseudo").value.trim();
  if (!pseudo) {
    signaler("Il faut un pseudonyme.");
    return;
  }
  etat.pseudo = pseudo;

  if (etat.partie) {
    await rejoindreLaPartie();
  } else {
    ecranChoixDeLUnivers();
  }
}

function ecranChoixDeLUnivers() {
  // UNE PORTE PAR MONDE, fabriquée à partir de ce que le serveur a lu dans
  // regles/univers/. Rien n'est écrit en dur ici : ni les noms, ni les
  // phrases, ni le fait qu'un monde soit ouvert. Ajouter un quatrième monde,
  // c'est ajouter un fichier — et déposer son image.
  //
  // L'image d'un monde porte son nom : site/images/porte-<nom>.png
  const portes = etat.univers.map((univers) => `
    <li class="monde monde-${univers.nom}${univers.disponible ? "" : " monde-ferme"}">
      <img src="images/porte-${univers.nom}.png"
           alt="La porte de ${echapper(univers.titre)}">
      <span class="phrase">${echapper(univers.titre)} ${univers.annee}<br>${univers.disponible
        ? echapper(univers.sous_titre)
        : "bientôt"}</span>
      <button type="button" onclick="creerLaPartie('${univers.nom}')"
              ${univers.disponible ? "" : "disabled"}>${univers.disponible
        ? "Entrer"
        : "Bientôt"}</button>
    </li>`).join("");

  dessiner(`
    <h1 class="titre">Choisis ton monde</h1>
    <p class="accroche">Choisissez votre monde avec soin. Le destin ne connaît aucun chemin de retour.</p>
    ${choixDeLaTaille()}
    <ul class="mondes">${portes}</ul>
    <img class="brume-portes" src="images/brume-portes.png" alt="">
  `, "portes");
}

// Le nombre de joueurs, parmi ceux que regles/roles.yaml sait composer.
// Une seule taille possible : rien à choisir, rien d'affiché.
function choixDeLaTaille() {
  const { tailles, par_defaut } = etat.tailles;
  if (tailles.length < 2) return "";
  const options = tailles.map((taille) =>
    `<option value="${taille}" ${taille === par_defaut ? "selected" : ""}>${taille} joueurs</option>`)
    .join("");
  return `<label for="taille">Combien de joueurs ?</label>
    <select id="taille">${options}</select>`;
}

function tailleChoisie() {
  const champ = document.getElementById("taille");
  return champ ? Number(champ.value) : etat.tailles.par_defaut;
}

async function creerLaPartie(nom) {
  try {
    memoriser(await poster("/api/parties",
      { pseudo: etat.pseudo, univers: nom, joueurs: tailleChoisie() }));
    lancerLaBoucle();
  } catch (souci) {
    signaler(souci.message);
  }
}

async function rejoindreLaPartie() {
  try {
    memoriser(await poster(`/api/parties/${etat.partie}/joueurs`, { pseudo: etat.pseudo }));
    lancerLaBoucle();
  } catch (souci) {
    signaler(souci.message);
  }
}

function memoriser(reponse) {
  etat.partie = reponse.partie;
  etat.jeton = reponse.jeton;
  // Le jeton reste dans cet onglet : c'est lui qui prouve qui je suis.
  sessionStorage.setItem("jeton:" + etat.partie, etat.jeton);
  history.replaceState(null, "", "/?partie=" + etat.partie);
}

/* ------------------------------------------------------ pendant la partie */

function lancerLaBoucle() {
  rafraichir();
  etat.boucle = setInterval(rafraichir, RYTHME);
}

async function rafraichir() {
  try {
    afficher(await lire(`/api/parties/${etat.partie}/vue?jeton=${etat.jeton}`));
  } catch (souci) {
    // Le serveur ne nous connaît plus (il a redémarré, ou la partie est
    // finie) : on arrête de demander et on repart de l'écran d'entrée.
    clearInterval(etat.boucle);
    sessionStorage.clear();
    etat.partie = null;
    etat.jeton = null;
    ecranConnexion();
    signaler(souci.message);
  }
}

function afficher(vue) {
  etat.vue = vue;
  appliquerLesCouleurs(vue.univers.couleurs);
  if (vue.phase === "attente") ecranSalleDAttente(vue);
  else if (vue.phase === "decouverte") ecranDecouverteDuRole(vue);
  else if (vue.phase === "nuit") ecranVillageQuiDort(vue);
  else if (vue.phase === "jour") ecranVillageEveille(vue);
  else if (vue.phase === "fin") ecranFinal(vue);
  // Redessinée à chaque rafraîchissement : sinon elle se fermerait seule
  // toutes les secondes et demie.
  montrerLaCarte(vue);
}

async function agir(action, valeur) {
  try {
    afficher(await poster(`/api/parties/${etat.partie}/actions`,
      { jeton: etat.jeton, action: action, valeur: valeur }));
  } catch (souci) {
    signaler(souci.message);
  }
}

function choisir(numero) { agir("choisir", numero); }
function voter(numero) { agir("voter", numero); }
function dire(numero) { agir("dire", numero); }

async function commencerLaPartie() {
  try {
    afficher(await poster(`/api/parties/${etat.partie}/commencer`, { jeton: etat.jeton }));
  } catch (souci) {
    signaler(souci.message);
  }
}

/* ------------------------------------------------------------- les écrans */

function ecranSalleDAttente(vue) {
  const lien = window.location.origin + "/?partie=" + vue.partie;
  const complet = vue.joueurs.length === vue.joueurs_attendus;

  dessiner(`
    <h1>${echapper(vue.univers.titre)}</h1>
    <p class="sous-titre">${vue.univers.annee} — ${echapper(vue.univers.sous_titre)}</p>
    <p class="consigne">${signale(vue, "presentation", echapper(vue.univers.presentation))}</p>

    <h2>${texteEcrit(vue, "attente_titre")}</h2>
    <p>${texteEcrit(vue, "attente_consigne")}</p>
    <div class="lien">
      <input id="lien" value="${echapper(lien)}" readonly>
      <button onclick="copierLeLien()">Copier</button>
    </div>

    <h2>Le village (${vue.joueurs.length} sur ${vue.joueurs_attendus})</h2>
    <ul class="village">
      ${vue.joueurs.map((joueur) => `<li>${joueurCliquable(joueur)}</li>`).join("")}
    </ul>

    ${annonceDeLaComposition(vue)}

    ${vue.je_suis_le_createur ? `
      <button class="large" onclick="commencerLaPartie()" ${complet ? "" : "disabled"}>
        ${complet ? "Commencer la partie" : "On attend le village…"}
      </button>` : `<p class="patiente">La partie commencera bientôt.</p>`}
  `);
}

// Publique, et par camp : combien de menaces, combien du village — jamais
// quels rôles, ni qui les porte.
function annonceDeLaComposition(vue) {
  if (!vue.composition || !vue.composition.length) return "";
  return `<h2>La composition</h2>
    <p class="composition">${vue.composition.map((ligne) =>
      `<strong>${ligne.nombre}</strong> · ${echapper(ligne.camp)}`).join(" — ")}</p>`;
}

function copierLeLien() {
  const champ = document.getElementById("lien");
  champ.select();
  if (!navigator.clipboard) {
    signaler("Le lien est sélectionné : copie-le à la main.");
    return;
  }
  navigator.clipboard.writeText(champ.value).then(
    () => signaler("Lien copié."),
    () => signaler("Le navigateur a refusé : le lien est sélectionné, copie-le.")
  );
}

function ecranDecouverteDuRole(vue) {
  dessiner(`
    <h2>${texteEcrit(vue, "decouverte_titre")}</h2>
    <div class="role">
      <p class="role-nom">${echapper(vue.moi.role.nom)}</p>
      <p class="role-camp">${echapper(vue.moi.role.camp)}</p>
      <p class="role-pouvoir">${echapper(vue.moi.role.pouvoir)}</p>
    </div>
    <p class="consigne">${texteEcrit(vue, "decouverte_consigne")}</p>
    ${annonceDeLaComposition(vue)}
${minuterie(vue)}
  `);
}

function ecranVillageQuiDort(vue) {
  const cibles = vue.cibles || [];

  dessiner(`
    <h1>${texteEcrit(vue, "nuit_titre")}</h1>
    <p class="sous-titre">${texteEcrit(vue, "nuit_numero", vue.numero_de_nuit)}</p>
    ${consigne(vue)}

    <h2>Ce qui s'est passé</h2>
    ${journal(vue)}

    ${cibles.length ? `<ul class="choix">${boutonsDeCible(vue, cibles)}</ul>` : ""}
    ${vue.mon_choix ? `<p class="patiente">${texteEcrit(vue, "nuit_choix_fait")}</p>` : ""}
    ${choixDesAllies(vue)}
    ${listeDuVillage(vue)}
    ${mesSecrets(vue)}
    ${minuterie(vue)}
  `);
}

function boutonsDeCible(vue, cibles) {
  return cibles.map((numero) => {
    const joueur = vue.joueurs.find((j) => j.numero === numero);
    const choisi = vue.mon_choix === numero ? "choisi" : "";
    return `<li><button class="${choisi}" onclick="choisir('${numero}')">
      ${echapper(joueur.pseudo)}</button></li>`;
  }).join("");
}

function choixDesAllies(vue) {
  const allies = vue.choix_des_allies || [];
  if (allies.length < 2) return "";
  const lignes = allies.map((allie) => `<p>${echapper(allie.pseudo)} :
    ${allie.cible ? echapper(allie.cible) : "n'a pas encore choisi"}</p>`).join("");
  return `<div class="secret">${lignes}</div>`;
}

function ecranVillageEveille(vue) {
  dessiner(`
    <h1>${texteEcrit(vue, "jour_titre")}</h1>
    <p class="sous-titre">${texteEcrit(vue, "jour_numero", vue.numero_de_nuit)}</p>

    <h2>Ce qui s'est passé</h2>
    ${journal(vue)}

    ${consigne(vue)}
    <h2>Le village</h2>
    <ul class="choix">${boutonsDeVote(vue)}</ul>
    ${listeDuVillage(vue)}

    ${vue.messages.length ? `<h2>Dire quelque chose</h2>
      <ul class="choix">${boutonsDeMessage(vue)}</ul>` : ""}
    ${discussion(vue)}
    ${mesSecrets(vue)}
    ${minuterie(vue)}
  `);
}

function boutonsDeVote(vue) {
  return vue.joueurs
    .filter((joueur) => joueur.vivant && joueur.numero !== vue.moi.numero)
    .map((joueur) => {
      const voix = vue.voix[joueur.numero] || 0;
      const choisi = vue.mon_vote === joueur.numero ? "choisi" : "";
      return `<li><button class="${choisi}" onclick="voter('${joueur.numero}')"
        ${vue.moi.vivant ? "" : "disabled"}>
        ${echapper(joueur.pseudo)}<span class="voix"
          title="${echapper(remplir(vue.univers.textes.vote_en_cours, voix, "{nombre}"))}"
          >${voix}</span></button></li>`;
    }).join("");
}

// Tout le village, vivants et morts. Chaque nom ouvre la carte du joueur ;
// les morts gardent leur rôle à côté, comme avant.
function listeDuVillage(vue) {
  return `<h2>Les joueurs</h2>
    <ul class="village">${vue.joueurs.map((joueur) => `
    <li class="${joueur.vivant ? "" : "mort"}">${joueurCliquable(joueur)}
      ${joueur.vivant ? "" : `<span class="role-revele">— ${echapper(joueur.role)}</span>`}
    </li>`).join("")}</ul>`;
}

function boutonsDeMessage(vue) {
  return vue.messages.map((texte, numero) =>
    `<li><button onclick="dire(${numero})">${echapper(texte)}</button></li>`).join("");
}

function discussion(vue) {
  if (!vue.discussion.length) return "";
  return `<ul class="discussion">${vue.discussion.map((message) => `
    <li><strong>${echapper(message.pseudo)}</strong> — ${echapper(message.texte)}</li>`)
    .join("")}</ul>`;
}

function ecranFinal(vue) {
  dessiner(`
    <h2>${texteEcrit(vue, "fin_titre")}</h2>
    <h1>${echapper(vue.resultat.camp)}</h1>
    <p class="sous-titre">${echapper(vue.resultat.texte)}</p>

    <h2>Qui était qui</h2>
    <ul class="village">
      ${vue.joueurs.map((joueur, rang) => `<li>${joueurCliquable(joueur)}
        <span class="voix">${echapper(vue.resultat.roles[rang].role)}</span></li>`).join("")}
    </ul>

    <h2>Ce qui s'est passé</h2>
    ${journal(vue, vue.journal.length)}
    <button class="large" onclick="rejouer()">Une autre partie</button>
  `);
}

function rejouer() {
  sessionStorage.clear();
  window.location.href = "/";
}

/* ------------------------------------------------------ la carte d'un joueur

   On clique sur un nom, sa carte s'ouvre. Elle n'affiche QUE ce que le
   serveur a envoyé : le rôle d'un autre joueur n'arrive dans la vue que si
   c'est moi, s'il est mort, si nous sommes de la même menace, ou si la
   partie est finie (jeu/vues.py, _role_visible). Sinon la carte dit « rôle
   inconnu » — et ce n'est pas l'écran qui le cache : le serveur n'a rien
   envoyé. La raison affichée est déduite de la vue, rien d'autre. */

function joueurCliquable(joueur) {
  return `<button class="joueur" onclick="ouvrirLaCarte('${joueur.numero}')">${echapper(joueur.pseudo)}</button>`;
}

function ouvrirLaCarte(numero) {
  etat.carte = numero;
  if (etat.vue) afficher(etat.vue);
}

function fermerLaCarte() {
  etat.carte = null;
  if (etat.vue) afficher(etat.vue);
}

document.addEventListener("keydown", (evenement) => {
  if (evenement.key === "Escape" && etat.carte) fermerLaCarte();
});

function ceQueDitLaCarte(vue, joueur) {
  if (joueur.numero === vue.moi.numero) {
    if (!vue.moi.role) {
      return { connu: false, role: "rôle pas encore tiré",
        raison: "C'est toi. Les rôles seront tirés au début de la partie." };
    }
    return { connu: true, role: vue.moi.role.nom, pouvoir: vue.moi.role.pouvoir,
      raison: "C'est toi : le serveur t'envoie ton propre rôle." };
  }
  if (!joueur.role) {
    return { connu: false, role: "rôle inconnu",
      raison: vue.phase === "attente"
        ? "Les rôles ne sont pas encore tirés."
        : "Le serveur ne t'a pas envoyé son rôle : tant que ce joueur est en vie, il reste secret." };
  }
  if (!joueur.vivant) {
    return { connu: true, role: joueur.role, raison: "Son rôle a été révélé à sa mort." };
  }
  if (vue.phase === "fin") {
    return { connu: true, role: joueur.role, raison: "La partie est finie : tous les rôles sont révélés." };
  }
  return { connu: true, role: joueur.role,
    raison: "Vous êtes du même camp, celui de la menace : vous vous connaissez." };
}

function montrerLaCarte(vue) {
  if (!etat.carte) return;
  const joueur = vue.joueurs.find((j) => j.numero === etat.carte);
  if (!joueur) { etat.carte = null; return; }
  const carte = ceQueDitLaCarte(vue, joueur);
  document.getElementById("ecran").insertAdjacentHTML("beforeend", `
    <div class="carte-joueur" role="dialog" aria-label="Carte de ${echapper(joueur.pseudo)}">
      <p class="carte-pseudo">${echapper(joueur.pseudo)}</p>
      <p class="carte-etat">${joueur.vivant ? "en vie" : "mort"}</p>
      <p class="carte-role${carte.connu ? "" : " inconnu"}">${echapper(carte.role)}</p>
      ${carte.pouvoir ? `<p class="carte-pouvoir">${echapper(carte.pouvoir)}</p>` : ""}
      <p class="carte-raison">${echapper(carte.raison)}</p>
      <button onclick="fermerLaCarte()">Fermer</button>
    </div>`);
}

/* ------------------------------------------------------- morceaux communs */

function journal(vue, combien) {
  const evenements = vue.journal.slice(-(combien || EVENEMENTS_AFFICHES));
  if (!evenements.length) return `<p class="patiente">Rien encore.</p>`;
  return `<ul class="journal">${evenements.map((evenement) => `
    <li><span class="quand">${echapper(evenement.quand)}</span>
      ${echapper(evenement.texte)}</li>`).join("")}</ul>`;
}

function mesSecrets(vue) {
  if (!vue.mes_revelations.length) return "";
  const lignes = vue.mes_revelations.slice(-3).map((secret) =>
    `<p>${echapper(secret.texte)}</p>`).join("");
  return `<h2>Ce que tu es seul à savoir</h2><div class="secret">${lignes}</div>`;
}

function consigne(vue) {
  // Un mort voit la partie continuer sans lui : son bandeau le dit.
  const classe = vue.moi.vivant ? "consigne" : "consigne bandeau";
  return `<p class="${classe}">${echapper(vue.instruction)}</p>`;
}

function minuterie(vue) {
  if (vue.secondes_restantes === null) return "";
  return `<p class="minuterie">${vue.secondes_restantes} s</p>`;
}

demarrer();
