'use strict';

const audio = $('audio');

let base = null;
let index = new Map(); // les mêmes morceaux, retrouvés tout de suite par leur identifiant
let pistes = [];     // { id, nom, artistes, album, favori, ecoutes, url, blob, … }, dans l'ordre d'ajout
let courantId = null; // morceau chargé dans le lecteur
let ordre = [];      // identifiants dans l'ordre de lecture (mélangé si aléatoire)
let pos = -1;        // place atteinte dans « ordre »
let source = [];     // morceaux de la liste d'où la lecture est partie
let contexte = 'tous'; // « tous », « favoris » ou l'identifiant d'une playlist
let file = [];       // morceaux demandés avec « Lire ensuite » ou « Ajouter à la file »
let minuterie = null; // null, 'fin' ou l'heure d'arrêt en millisecondes

const CLE_PREFS = 'preferences';
const CLE_REPRISE = 'reprise';
const prefs = Object.assign(
  { aleatoire: false, repetition: 'tout', vitesse: 1, reprise: false, moyen: 'telephone' },
  JSON.parse(localStorage.getItem(CLE_PREFS) || '{}')
);
prefs.tris ??= { tous: prefs.tri || 'ajout' };   // un tri par liste
const garderPrefs = () => localStorage.setItem(CLE_PREFS, JSON.stringify(prefs));
const trouver = (id) => index.get(id);

/* ---------- Journal d'essai ---------- */

const CLE_JOURNAL = 'journal';

function noter(texte) {
  const heure = new Date().toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const ecran = document.visibilityState === 'hidden' ? 'caché' : 'visible';
  const lignes = (localStorage.getItem(CLE_JOURNAL) || '').split('\n').filter(Boolean);
  lignes.push(`${heure} [${ecran}] ${texte}`);
  localStorage.setItem(CLE_JOURNAL, lignes.slice(-400).join('\n'));
  if (page === 'reglages') afficherJournal();
}

function afficherJournal() {
  $('journal').textContent = (localStorage.getItem(CLE_JOURNAL) || '').split('\n').reverse().join('\n');
}

/* ---------- Stockage sur le téléphone ---------- */

function ouvrirBase() {
  return new Promise((resoudre, rejeter) => {
    const demande = indexedDB.open('ma-musique', 2);
    // Les fichiers audio (« morceaux ») ne sont jamais réécrits : titres, favoris et playlists
    // vont dans « infos ».
    demande.onupgradeneeded = (e) => {
      if (e.oldVersion < 1) demande.result.createObjectStore('morceaux', { keyPath: 'id', autoIncrement: true });
      if (e.oldVersion < 2) demande.result.createObjectStore('infos', { keyPath: 'id' });
    };
    demande.onsuccess = () => {
      demande.result.onversionchange = () => demande.result.close();
      resoudre(demande.result);
    };
    demande.onerror = () => rejeter(demande.error);
  });
}

function transaction(mode, action, magasin = 'morceaux') {
  return new Promise((resoudre, rejeter) => {
    const t = base.transaction(magasin, mode);
    const demande = action(t.objectStore(magasin));
    t.oncomplete = () => resoudre(demande.result);
    t.onerror = t.onabort = () => rejeter(t.error);
  });
}

// Les adresses des fichiers sont préparées à l'avance : écran éteint, iOS
// n'autorise l'enchaînement que si le morceau suivant démarre immédiatement.
const versPiste = (m, infos = {}) => {
  const piste = {
    id: m.id, original: m.nom, blob: m.blob,
    url: URL.createObjectURL(m.blob), pochette: null, petite: null, etiquettes: infos.fiche || {}, infos
  };
  appliquerInfos(piste);
  return piste;
};

// « Gazo - DIE » ou « GAZO x Freeze Corleone - DRILL FR 4 » : le début du nom donne les artistes.
// Dans les vidéos YouTube, le fichier ne contient souvent que le nom de la chaîne.
const artistesDuNom = (nom) => (nom.includes(' - ') ? nom.split(' - ')[0].split(/ x /i).join(', ').trim() : '');

// L'artiste est affiché à part : inutile de le répéter dans le titre.
const titreDuNom = (nom) => nom.split(' - ').slice(1).join(' - ').trim() || nom;

// Ce que tu as modifié à la main passe avant ce qui est écrit dans le fichier.
function appliquerInfos(piste) {
  const { infos, etiquettes } = piste;
  piste.nom = infos.titre || titreDuNom(piste.original);
  piste.artistes = infos.artistes ?? (artistesDuNom(piste.original) || etiquettes.artiste || '');
  piste.album = infos.album ?? etiquettes.album ?? '';
  piste.favori = !!infos.favori;
  piste.ecoutes = infos.ecoutes || 0;
  const image = infos.image || infos.vignette || etiquettes.pochette;
  if (piste.image !== image) {
    if (piste.pochette) URL.revokeObjectURL(piste.pochette);
    piste.image = image;
    piste.pochette = image ? URL.createObjectURL(image) : null;
  }
  if (piste.petiteImage !== infos.petite) {
    if (piste.petite) URL.revokeObjectURL(piste.petite);
    piste.petiteImage = infos.petite;
    piste.petite = infos.petite ? URL.createObjectURL(infos.petite) : null;
  }
  piste.duree = etiquettes.duree || 0;
  piste.texte = null;   // texte de recherche, refait à la demande
}

// Pochettes, artistes et albums sont lus après l'affichage de la liste, un fichier à la fois.
// Le résultat (« fiche ») est gardé : à l'ouverture suivante, il n'y a plus rien à relire.
const estPret = (piste) => piste.infos.fiche && (piste.infos.petite || !piste.image);
let preparation = Promise.resolve();
function preparerPiste(piste) {
  preparation = preparation.then(async () => {
    try {
      const etiquettes = await lireEtiquettes(piste.blob);
      if (!trouver(piste.id)) return;
      const { pochette, ...fiche } = etiquettes;
      const nouveau = { fiche };
      piste.etiquettes = etiquettes;
      appliquerInfos(piste);
      majLigne(piste);
      // Une seule fois par morceau : pochette carrée, sans bandes noires, et sa petite copie.
      try {
        if (pochette && !piste.infos.vignette) nouveau.vignette = await recadrer(pochette);
        const image = piste.infos.image || nouveau.vignette || piste.infos.vignette;
        if (image) nouveau.petite = await miniature(image);
      } catch { /* image illisible : on garde l'icône */ }
      if (!trouver(piste.id)) return;
      piste.etiquettes = fiche;
      await changerInfos(piste, nouveau);
      majLigne(piste);
      if (piste.id === courantId) majCourant();
    } catch { /* fichier sans informations lisibles */ }
  });
}

function ajouter(morceau) {
  const piste = versPiste(morceau);
  pistes.push(piste);
  index.set(piste.id, piste);
  if (ordre.length && contexte === 'tous') {
    source.push(piste.id);
    ordre.push(piste.id);
  }
  preparerPiste(piste);
  dessiner();
  programmerSauvegarde();
  return piste;
}

async function charger() {
  const morceaux = await transaction('readonly', (s) => s.getAll());
  const infos = await transaction('readonly', (s) => s.getAll(), 'infos');
  const parId = new Map(infos.map((i) => [i.id, i]));
  playlists = parId.get('playlists')?.liste || [];
  attendues = parId.get('attendues') || null;
  pistes = morceaux.map((m) => versPiste(m, parId.get(m.id)));
  index = new Map(pistes.map((p) => [p.id, p]));
  chargee = true;
  dessiner();
  const aPreparer = pistes.filter((p) => !estPret(p));
  aPreparer.forEach(preparerPiste);
  if (aPreparer.length) preparation = preparation.then(dessiner); // une fois tout lu
}

async function importer(fichiers) {
  let ajoutes = 0;
  let echecs = 0;
  for (const fichier of fichiers) {
    dire(`Import ${ajoutes + echecs + 1} sur ${fichiers.length}…`);
    const morceau = {
      nom: fichier.name.replace(/\.[^.]+$/, ''),
      blob: fichier,
      ajoute: Date.now()
    };
    try {
      morceau.id = await transaction('readwrite', (s) => s.add(morceau));
      await reprendreArrivee(ajouter(morceau));
      ajoutes++;
    } catch (erreur) {
      echecs++;
      noter(`import raté : ${fichier.name} (${erreur && erreur.name})`);
    }
  }
  dire(pluriel(ajoutes, 'musique') + (ajoutes > 1 ? ' ajoutées' : ' ajoutée') + (echecs ? `, ${echecs} en échec (plus de place ?)` : ''));
  noter(`import : ${ajoutes} réussi(s), ${echecs} raté(s)`);
}

async function supprimer(piste) {
  if (!await confirmer(`Supprimer « ${piste.nom} » ?`, 'La musique sera effacée de ce téléphone.', 'Supprimer')) return;
  await effacerPiste(piste);
  confirme('Musique supprimée');
  dessiner();
}

async function effacerPiste(piste) {
  await transaction('readwrite', (s) => s.delete(piste.id));
  await oublierInfos(piste.id);
  source = source.filter((id) => id !== piste.id);
  pistes.splice(pistes.indexOf(piste), 1);
  index.delete(piste.id);
  file = file.filter((id) => id !== piste.id);
  const i = ordre.indexOf(piste.id);
  if (i >= 0) {
    ordre.splice(i, 1);
    if (i <= pos) pos--;
  }
  if (piste.id === courantId) {
    courantId = null;
    audio.removeAttribute('src');
    audio.load();
    afficherAvance(0);
    $('position').textContent = $('duree').textContent = '0:00';
    majCourant();
    majBouton();
  }
  URL.revokeObjectURL(piste.url);
  if (piste.pochette) URL.revokeObjectURL(piste.pochette);
  if (piste.petite) URL.revokeObjectURL(piste.petite);
  garderPosition();
}

/* ---------- Lecture ---------- */

function melanger(ids) {
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

// Prépare l'ordre de lecture à partir d'un morceau.
function composerOrdre(id) {
  let ids = source.filter((x) => trouver(x));
  if (!ids.length) ids = pistes.map((p) => p.id);
  if (prefs.aleatoire) {
    ordre = id === null ? melanger(ids) : [id, ...melanger(ids.filter((x) => x !== id))];
    pos = id === null ? -1 : 0;
  } else {
    ordre = ids;
    pos = ids.indexOf(id);
  }
}

function charger_piste(id) {
  const piste = trouver(id);
  if (!piste) return null;
  courantId = id;
  positionAReprendre = null;
  ecouteComptee = false;
  audio.src = piste.url;
  audio.defaultPlaybackRate = audio.playbackRate = prefs.vitesse;
  tempsPrecedent = 0;
  majBoucle();
  majCourant();
  majActif();
  return piste;
}

/* Début et fin choisis avec « Couper le début ou la fin » (le fichier n'est jamais modifié). */

let tempsPrecedent = 0;   // pour ne réagir qu'en passant la fin en écoutant, pas en déplaçant le curseur
const debutDe = (piste) => piste?.infos.debut || 0;
const finDe = (piste) => piste?.infos.fin || 0;

// L'iPhone sait répéter un morceau entier tout seul ; un morceau coupé, c'est à nous de le faire.
function majBoucle() {
  const piste = trouver(courantId);
  audio.loop = prefs.repetition === 'un' && minuterie !== 'fin' && !debutDe(piste) && !finDe(piste);
}

// Un morceau coupé repart de son début si on retouche Lecture, au lieu de jouer la partie coupée.
function arreterIci() {
  audio.pause();
  const piste = trouver(courantId);
  if (finDe(piste)) audio.currentTime = tempsPrecedent = debutDe(piste);
}

function finDuMorceau() {
  noter('fin du morceau');
  if (minuterie === 'fin') { arreterIci(); return finMinuterie(); }
  if (prefs.repetition === 'un') {
    audio.currentTime = debutDe(trouver(courantId));
    ecouteComptee = false;
    return demarrer();
  }
  suivant(true);
}

function verifierFin() {
  const t = audio.currentTime;
  const avant = tempsPrecedent;
  tempsPrecedent = t;
  // Un morceau répété compte une écoute à chaque tour.
  if (audio.loop && avant > audio.duration - 2 && t < 2) ecouteComptee = false;
  const fin = finDe(trouver(courantId));
  if (fin && avant < fin && t >= fin && t - avant < 3 && !audio.paused && !$('coupe').open) finDuMorceau();
}

function lire(id) {
  const piste = charger_piste(id);
  if (!piste) return;
  demarrer();
  noter(`début : ${piste.nom}`);
  garderPosition();
}

// Lit un morceau, puis la suite de la liste où on l'a touché (sans le filtre de recherche).
function choisir(id, v = 'tous') {
  contexte = v;
  source = idsDe(v);
  composerOrdre(id);
  lire(id);
}

function toutLire(aleatoire, v = 'tous', avecRecherche = false) {
  const ids = idsDe(v, avecRecherche);
  if (!ids.length) return;
  reglerAleatoire(aleatoire);
  contexte = v;
  source = ids;
  composerOrdre(null);
  pos = 0;
  lire(ordre[0]);
}

let veutJouer = false;   // l'utilisateur écoute (et n'a pas mis en pause)

function demarrer() {
  veutJouer = true;
  audio.play().catch((erreur) => noter(`lecture refusée (${erreur.name})`));
}

function basculer() {
  if (courantId === null) toutLire(prefs.aleatoire);
  else if (audio.paused) demarrer();
  else audio.pause();
}

// « auto » : le morceau s'est terminé tout seul.
function suivant(auto = false) {
  if (file.length) return lire(file.shift());
  if (!ordre.length) return toutLire(prefs.aleatoire);
  if (pos + 1 >= ordre.length) {
    if (auto && prefs.repetition === 'non') return arreterIci();
    if (prefs.aleatoire) melanger(ordre);
    pos = -1;
  }
  pos++;
  lire(ordre[pos]);
}

function precedent() {
  const debut = debutDe(trouver(courantId));
  if (audio.currentTime > debut + 3 || !ordre.length) { audio.currentTime = debut; return; }
  // Après un morceau pris dans la file, on revient à celui d'avant.
  if (ordre[pos] === courantId) pos = (pos - 1 + ordre.length) % ordre.length;
  pos = Math.max(pos, 0);
  lire(ordre[pos]);
}

function reglerAleatoire(actif) {
  prefs.aleatoire = actif;
  garderPrefs();
  $('aleatoire').setAttribute('aria-pressed', String(actif));
}

const TEXTES_REPETITION = {
  tout: 'Répète toute la liste', un: 'Répète ce morceau', non: 'S’arrête à la fin de la liste'
};

function reglerRepetition(mode) {
  prefs.repetition = mode;
  garderPrefs();
  majBoucle();
  changerIcone($('repetition'), mode === 'un' ? 'repeter-un' : 'repeter');
  $('repetition').setAttribute('aria-pressed', String(mode !== 'non'));
  $('repetition').setAttribute('aria-label', TEXTES_REPETITION[mode]);
}

const VITESSES = [0.75, 0.9, 1, 1.1, 1.25, 1.5];
const texteVitesse = (v) => (v === 1 ? 'Normale' : `${String(v).replace('.', ',')} ×`);

function reglerVitesse(valeur) {
  prefs.vitesse = valeur;
  garderPrefs();
  audio.defaultPlaybackRate = audio.playbackRate = valeur;
  $('vitesse').lastChild.textContent = valeur === 1 ? 'Vitesse' : texteVitesse(valeur);
  $('vitesse').setAttribute('aria-pressed', String(valeur !== 1));
  majPosition();
}

/* ---------- File d'attente ---------- */

function mettreEnFile(id, enPremier) {
  if (courantId === null) return choisir(id);
  if (enPremier) file.unshift(id);
  else file.push(id);
  confirme(enPremier ? 'Sera lu juste après' : 'Ajouté à la suite');
  afficherSuite();
  garderPosition();
}

/* ---------- Arrêt automatique ---------- */

let alarme = null;

function reglerMinuterie(valeur) {
  clearTimeout(alarme);
  minuterie = valeur === 'fin' ? 'fin' : Number(valeur) ? Date.now() + Number(valeur) * 60000 : null;
  if (typeof minuterie === 'number') alarme = setTimeout(verifierMinuterie, minuterie - Date.now());
  majBoucle();
  afficherReste();
}

function finMinuterie() {
  reglerMinuterie('0');
  noter('arrêt automatique');
}

// Vérifiée aussi pendant la lecture : écran éteint, les minuteurs peuvent prendre du retard.
function verifierMinuterie() {
  if (typeof minuterie === 'number' && Date.now() >= minuterie) {
    audio.pause();
    finMinuterie();
  }
}

function afficherReste() {
  $('reste').textContent = typeof minuterie === 'number'
    ? `${Math.max(1, Math.ceil((minuterie - Date.now()) / 60000))} min`
    : minuterie === 'fin' ? 'Fin du titre' : 'Arrêt auto';
  $('minuterie').setAttribute('aria-pressed', String(minuterie !== null));
}

/* ---------- Reprise ---------- */

let dernierEnregistrement = 0;
let positionAReprendre = null;

function garderPosition() {
  if (!prefs.reprise || courantId === null) return;
  dernierEnregistrement = Date.now();
  localStorage.setItem(CLE_REPRISE, JSON.stringify({
    id: courantId, temps: positionAReprendre ?? audio.currentTime, ordre, pos, file, source, contexte
  }));
}

function reprendre() {
  if (!prefs.reprise) return;
  const e = JSON.parse(localStorage.getItem(CLE_REPRISE) || 'null');
  if (!e || !trouver(e.id) || courantId !== null) return;
  ordre = e.ordre.filter((id) => trouver(id));
  pos = Math.min(e.pos, ordre.length - 1);
  file = e.file.filter((id) => trouver(id));
  contexte = e.contexte || 'tous';
  source = (e.source || ordre).filter((id) => trouver(id));
  if (contexte === 'tous') {
    pistes.forEach((p) => {
      if (!ordre.includes(p.id)) { ordre.push(p.id); source.push(p.id); }
    });
  }
  charger_piste(e.id);   // prêt à repartir, sans démarrer tout seul
  positionAReprendre = e.temps;
}

/* ---------- Affichage ---------- */

function majCourant() {
  const piste = trouver(courantId);
  document.querySelectorAll('#mini .titre, #lecteur .titre, #voiture .titre').forEach((e) => { e.textContent = piste?.nom || ''; });
  document.querySelectorAll('#mini .artiste, #lecteur .artiste, #voiture .artiste').forEach((e) => { e.textContent = piste?.artistes || ''; });
  document.querySelector('#mini .pochette').src = piste?.pochette || 'icone-180.png';
  document.querySelector('#lecteur .pochette').src = piste?.pochette || 'icone-512.png';
  $('mini').hidden = !piste || !!choisies;
  if (!piste) $('lecteur').hidden = true;
  $('provenance').textContent = nomDeVue(contexte);
  $('coeur').setAttribute('aria-pressed', String(!!piste?.favori));
  changerIcone($('coeur'), piste?.favori ? 'coeur-plein' : 'coeur');
  if (piste) teinter(piste);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = piste ? new MediaMetadata({
      title: piste.nom,
      artist: piste.artistes || 'Ma Musique',
      album: piste.album,
      artwork: [{ src: piste.pochette || new URL('icone-512.png', location.href).href, sizes: '512x512' }]
    }) : null;
  }
  afficherSuite();
}

// Le fond du lecteur reprend la couleur la plus présente de la pochette, assez sombre pour lire dessus.
async function teinter(piste) {
  const { image } = piste;
  if (!piste.teinte || piste.teinte.image !== image) {
    let couleur = '';
    if (image) {
      try {
        const toile = document.createElement('canvas');
        toile.width = toile.height = 24;
        const dessin = toile.getContext('2d', { willReadFrequently: true });
        dessin.drawImage(await createImageBitmap(image), 0, 0, 24, 24);
        couleur = couleurDominante(dessin.getImageData(0, 0, 24, 24).data);
      } catch { /* image illisible : teinte par défaut */ }
    }
    piste.teinte = { image, couleur };
  }
  if (piste.id === courantId) $('lecteur').style.setProperty('--teinte', piste.teinte.couleur || '#3b2d7a');
}

function couleurDominante(pixels) {
  // Les pixels vifs comptent plus que les gris, les blancs et les noirs.
  let [r, v, b, total] = [0, 0, 0, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    const [pr, pv, pb] = pixels.subarray(i, i + 3);
    const poids = (Math.max(pr, pv, pb) - Math.min(pr, pv, pb)) ** 2 + 20;
    r += pr * poids; v += pv * poids; b += pb * poids; total += poids;
  }
  [r, v, b] = [r / total, v / total, b / total];
  const lumiere = (0.2126 * r + 0.7152 * v + 0.0722 * b) || 1;
  const facteur = Math.min(1, 62 / lumiere);
  return `rgb(${[r, v, b].map((c) => Math.round(c * facteur)).join(' ')})`;
}

function afficherSuite() {
  const suite = $('suite');
  suite.textContent = '';
  const prochains = [
    ...file.map((id, i) => ({ id, rang: i })),
    ...ordre.slice(pos + 1, pos + 21).map((id) => ({ id, rang: null }))
  ];
  for (const { id, rang } of prochains) {
    const piste = trouver(id);
    if (!piste) continue;
    const ligne = element('li');
    const titre = element('button', 'morceau');
    titre.append(image(imageDe(piste)), textes(piste.nom, [piste.artistes, rang !== null ? 'ajouté par toi' : ''].filter(Boolean).join(' · ')));
    titre.onclick = () => {
      if (rang !== null) file.splice(rang, 1);
      else pos = ordre.indexOf(id);
      lire(id);
    };
    ligne.append(titre);
    const retirer = boutonIcone('croix', `Retirer ${piste.nom} de la suite`, 'rond plus');
    retirer.onclick = () => {
      if (rang !== null) file.splice(rang, 1);
      else ordre.splice(ordre.indexOf(id, pos + 1), 1);
      confirme('Retiré de la suite');
      afficherSuite();
      garderPosition();
    };
    ligne.append(retirer);
    suite.append(ligne);
  }
  $('suite-vider').hidden = !file.length;
  $('suite-garder').hidden = !suite.children.length;
  if (!suite.children.length) {
    suite.append(element('li', 'vide', prefs.repetition === 'non' ? 'Rien après ce morceau.' : 'Ensuite, la liste recommence.'));
  }
}

function majBouton() {
  document.querySelectorAll('.lecture').forEach((b) => {
    changerIcone(b, audio.paused ? 'lecture' : 'pause');
    b.setAttribute('aria-label', audio.paused ? 'Lecture' : 'Pause');
  });
}

function afficherAvance(part) {
  $('progression').value = part * 1000;
  $('progression').style.setProperty('--avance', part * 100);
  $('mini').style.setProperty('--avance', part * 100);
}

const minutes = (s) => Number.isFinite(s)
  ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  : '0:00';

function majPosition() {
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(audio.duration)) {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      position: Math.min(audio.currentTime, audio.duration),
      playbackRate: audio.playbackRate
    });
  }
}

/* ---------- Branchements ---------- */

$('fichiers').onchange = async (e) => {
  const fichiers = [...e.target.files];
  e.target.value = '';
  if (fichiers.length) await importer(fichiers);
};
document.querySelectorAll('.lecture').forEach((b) => { b.onclick = basculer; });
document.querySelectorAll('.suivant').forEach((b) => { b.onclick = () => suivant(); });
$('precedent').onclick = precedent;
function ouvrirLecteur() {
  $('lecteur').hidden = false;
  afficherReste();
}
function fermerLecteur() { $('lecteur').hidden = true; }
$('ouvrir').onclick = ouvrirLecteur;
$('fermer').onclick = fermerLecteur;
$('lecteur-options').onclick = () => { const piste = trouver(courantId); if (piste) ouvrirMenu(piste); };
$('suite-vider').onclick = () => { file = []; afficherSuite(); garderPosition(); confirme('Tes ajouts sont enlevés de la suite'); };
// Le morceau en cours et tout ce qui le suit deviennent une playlist.
$('suite-garder').onclick = async () => {
  const ids = [...new Set([courantId, ...file, ...ordre.slice(pos + 1)])].filter(trouver);
  $('file').close();
  const playlist = await creerPlaylist();
  if (!playlist) return;
  playlist.morceaux.push(...ids);
  await garderPlaylists();
  confirme(`${pluriel(ids.length, 'musique')} dans « ${playlist.nom} »`);
  dessiner();
};
$('ouvrir-file').onclick = () => { afficherSuite(); $('file').showModal(); };

// Glisser vers le bas ferme le lecteur, comme dans les autres applis de musique.
let toucheDepart = null;
$('lecteur').addEventListener('touchstart', (e) => {
  toucheDepart = e.touches.length === 1 && e.target !== $('progression') ? e.touches[0] : null;
}, { passive: true });
$('lecteur').addEventListener('touchend', (e) => {
  if (!toucheDepart) return;
  const fin = e.changedTouches[0];
  const bas = fin.clientY - toucheDepart.clientY;
  const cote = fin.clientX - toucheDepart.clientX;
  if (bas > 90 && bas > 2 * Math.abs(cote)) fermerLecteur();
  else balayer(cote, bas);
}, { passive: true });

// Glisser vers la gauche ou la droite change de morceau, dans le lecteur comme dans la barre du bas.
function balayer(cote, bas) {
  if (Math.abs(cote) < 70 || Math.abs(cote) < 2 * Math.abs(bas)) return;
  if (cote < 0) suivant();
  else precedent();
}
let barreDepart = null;
$('mini').addEventListener('touchstart', (e) => { barreDepart = e.touches.length === 1 ? e.touches[0] : null; }, { passive: true });
$('mini').addEventListener('touchend', (e) => {
  if (!barreDepart) return;
  const fin = e.changedTouches[0];
  balayer(fin.clientX - barreDepart.clientX, fin.clientY - barreDepart.clientY);
}, { passive: true });

$('aleatoire').onclick = () => {
  reglerAleatoire(!prefs.aleatoire);
  composerOrdre(courantId);
  afficherSuite();
  garderPosition();
  confirme(prefs.aleatoire ? 'Lecture aléatoire activée' : 'Lecture dans l’ordre');
};
$('repetition').onclick = () => {
  reglerRepetition({ tout: 'un', un: 'non', non: 'tout' }[prefs.repetition]);
  confirme(TEXTES_REPETITION[prefs.repetition]);
};
$('vitesse').onclick = async () => {
  const valeur = await proposer('Vitesse de lecture', VITESSES.map((v) => ({ valeur: v, texte: texteVitesse(v) })), prefs.vitesse);
  if (!valeur) return;
  reglerVitesse(valeur);
  confirme(`Vitesse : ${texteVitesse(valeur).toLowerCase()}`);
};
$('minuterie').onclick = async () => {
  const choix = [
    { valeur: '0', texte: 'Ne pas arrêter' }, { valeur: '15', texte: 'Dans 15 minutes' },
    { valeur: '30', texte: 'Dans 30 minutes' }, { valeur: '60', texte: 'Dans 1 heure' },
    { valeur: 'fin', texte: 'À la fin de ce morceau' }
  ];
  const actuel = minuterie === null ? '0' : minuterie === 'fin' ? 'fin' : undefined;
  const valeur = await proposer('Arrêter la musique toute seule', choix, actuel);
  if (valeur === undefined) return;
  reglerMinuterie(valeur);
  confirme(valeur === '0' ? 'Pas d’arrêt automatique' : valeur === 'fin' ? 'Arrêt à la fin de ce morceau'
    : valeur === '60' ? 'Arrêt dans 1 heure' : `Arrêt dans ${valeur} minutes`);
};
$('reprise').onchange = (e) => {
  prefs.reprise = e.target.checked;
  garderPrefs();
  if (prefs.reprise) garderPosition();
  else localStorage.removeItem(CLE_REPRISE);
  confirme(prefs.reprise ? 'Reprise activée' : 'Reprise désactivée');
};
$('progression').oninput = (e) => {
  if (!Number.isFinite(audio.duration)) return;
  audio.currentTime = (e.target.value / 1000) * audio.duration;
  afficherAvance(e.target.value / 1000);
};
$('effacer').onclick = () => { localStorage.removeItem(CLE_JOURNAL); afficherJournal(); confirme('Journal effacé'); };
$('copier').onclick = async () => {
  await navigator.clipboard.writeText(localStorage.getItem(CLE_JOURNAL) || '');
  $('copier').textContent = 'Copié';
};

audio.onended = finDuMorceau;
audio.onplay = () => { majBouton(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; };
audio.onpause = () => {
  if (!audio.error && !audio.ended) veutJouer = false;
  majBouton();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  if (!audio.ended) noter(`pause à ${minutes(audio.currentTime)}`);
  garderPosition();
};
audio.onplaying = () => {
  noter('le son joue');
  declarerCommandes();
  majPosition();
  reparee = null;
  illisibles = 0;
  const piste = trouver(courantId);
  if (piste?.illisible) { piste.illisible = false; majLigne(piste); }
};
audio.onseeked = majPosition;
audio.onloadedmetadata = () => {
  const depart = positionAReprendre ?? debutDe(trouver(courantId));
  if (depart && depart < audio.duration) audio.currentTime = depart;
  positionAReprendre = null;
  $('duree').textContent = minutes(audio.duration);
  majPosition();
};
audio.ontimeupdate = () => {
  $('position').textContent = minutes(audio.currentTime);
  if (audio.duration) afficherAvance(audio.currentTime / audio.duration);
  verifierMinuterie();
  verifierFin();
  compterEcoute();
  if (!$('lecteur').hidden) afficherReste();
  if (Date.now() - dernierEnregistrement > 5000) garderPosition();
};

/* Un fichier que l'iPhone n'arrive pas à lire : on réessaie une fois, puis on passe au suivant. */

let reparee = null;     // morceau dont l'adresse vient d'être refaite
let illisibles = 0;     // à la suite : on ne parcourt pas toute la liste pour rien

audio.onerror = () => {
  const piste = trouver(courantId);
  if (!audio.error || !piste) return;
  noter(`erreur audio ${audio.error.code} : ${piste.nom}`);
  if (reparee !== piste.id) {
    // Souvent, seule l'adresse du fichier est perdue (appli restée longtemps de côté).
    reparee = piste.id;
    const temps = positionAReprendre ?? (audio.currentTime || null);
    URL.revokeObjectURL(piste.url);
    piste.url = URL.createObjectURL(piste.blob);
    audio.src = piste.url;
    positionAReprendre = temps;
    if (veutJouer) demarrer();
    return;
  }
  piste.illisible = true;
  majLigne(piste);
  if (!veutJouer) return dire(`« ${piste.nom} » est illisible.`);
  if (++illisibles >= Math.min(5, ordre.length + file.length)) {
    veutJouer = false;
    illisibles = 0;
    audio.pause();
    majBouton();
    return dire('Plusieurs musiques de suite sont illisibles : j’arrête la lecture.');
  }
  dire(`« ${piste.nom} » est illisible : je passe au suivant.`);
  suivant(true);
};

document.addEventListener('visibilitychange', () => {
  garderPosition();
  verifierMinuterie();
  noter(document.visibilityState === 'hidden' ? 'appli mise de côté' : 'appli réaffichée');
});

// Boutons de l'écran verrouillé et des écouteurs. L'iPhone affiche « 10 secondes » à la place des
// flèches si l'avance rapide est déclarée, ou si les flèches sont déclarées avant que le son joue :
// on les redéclare donc à chaque démarrage.
function declarerCommandes() {
  if (!('mediaSession' in navigator)) return;
  const actions = {
    play: demarrer,
    pause: () => audio.pause(),
    previoustrack: precedent, // reprend le morceau au début ; un 2e appui passe au précédent
    nexttrack: () => suivant(),
    seekbackward: null,
    seekforward: null,
    seekto: (d) => { audio.currentTime = d.seekTime; }
  };
  for (const [nom, action] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(nom, action); } catch { /* action non gérée */ }
  }
}
declarerCommandes();

// Safari récent : indique que l'appli est un lecteur de musique.
if (navigator.audioSession) navigator.audioSession.type = 'playback';

if ('serviceWorker' in navigator) {
  // Une mise à jour s'applique tout de suite, sauf si de la musique joue.
  const dejaInstallee = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (dejaInstallee && audio.paused) location.reload();
  });
  navigator.serviceWorker.register('sw.js');
}
