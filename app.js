'use strict';

const $ = (id) => document.getElementById(id);
const audio = $('audio');

let base = null;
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
  { aleatoire: false, repetition: 'tout', vitesse: 1, reprise: false },
  JSON.parse(localStorage.getItem(CLE_PREFS) || '{}')
);
const garderPrefs = () => localStorage.setItem(CLE_PREFS, JSON.stringify(prefs));
const trouver = (id) => pistes.find((p) => p.id === id);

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
  afficherJournal();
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
    url: URL.createObjectURL(m.blob), pochette: null, etiquettes: {}, infos
  };
  appliquerInfos(piste);
  return piste;
};

// « Gazo - DIE » ou « GAZO x Freeze Corleone - DRILL FR 4 » : le début du nom donne les artistes.
// Dans les vidéos YouTube, le fichier ne contient souvent que le nom de la chaîne.
const artistesDuNom = (nom) => (nom.includes(' - ') ? nom.split(' - ')[0].split(/ x /i).join(', ').trim() : '');

// Ce que tu as modifié à la main passe avant ce qui est écrit dans le fichier.
function appliquerInfos(piste) {
  const { infos, etiquettes } = piste;
  piste.nom = infos.titre || piste.original;
  piste.artistes = infos.artistes ?? (artistesDuNom(piste.original) || etiquettes.artiste || '');
  piste.album = infos.album ?? etiquettes.album ?? '';
  piste.favori = !!infos.favori;
  piste.ecoutes = infos.ecoutes || 0;
  const image = infos.image || etiquettes.pochette;
  if (piste.image !== image) {
    if (piste.pochette) URL.revokeObjectURL(piste.pochette);
    piste.image = image;
    piste.pochette = image ? URL.createObjectURL(image) : null;
  }
}

// Pochettes, artistes et albums sont lus après l'affichage de la liste, un fichier à la fois.
let preparation = Promise.resolve();
function preparerPiste(piste) {
  preparation = preparation.then(async () => {
    try {
      const etiquettes = await lireEtiquettes(piste.blob);
      if (!trouver(piste.id)) return;
      piste.etiquettes = etiquettes;
      appliquerInfos(piste);
      majLigne(piste);
      if (piste.id === courantId) majCourant();
    } catch { /* fichier sans informations lisibles */ }
  });
}

function ajouter(morceau) {
  const piste = versPiste(morceau);
  pistes.push(piste);
  if (ordre.length && contexte === 'tous') {
    source.push(piste.id);
    ordre.push(piste.id);
  }
  preparerPiste(piste);
  afficherListe();
}

async function charger() {
  const morceaux = await transaction('readonly', (s) => s.getAll());
  const infos = await transaction('readonly', (s) => s.getAll(), 'infos');
  const parId = new Map(infos.map((i) => [i.id, i]));
  playlists = parId.get('playlists')?.liste || [];
  pistes = morceaux.map((m) => versPiste(m, parId.get(m.id)));
  afficherVues();
  afficherListe();
  pistes.forEach(preparerPiste);
  preparation = preparation.then(afficherListe); // tri par artiste ou album, une fois tout lu
}

async function importer(fichiers) {
  let ajoutes = 0;
  let echecs = 0;
  for (const fichier of fichiers) {
    $('message').textContent = `Import ${ajoutes + echecs + 1} sur ${fichiers.length}…`;
    const morceau = {
      nom: fichier.name.replace(/\.[^.]+$/, ''),
      blob: fichier,
      ajoute: Date.now()
    };
    try {
      morceau.id = await transaction('readwrite', (s) => s.add(morceau));
      ajouter(morceau);
      ajoutes++;
    } catch (erreur) {
      echecs++;
      noter(`import raté : ${fichier.name} (${erreur && erreur.name})`);
    }
  }
  $('message').textContent = `${ajoutes} musique(s) importée(s)` + (echecs ? `, ${echecs} en échec (place insuffisante ?)` : '') + '.';
  noter(`import : ${ajoutes} réussi(s), ${echecs} raté(s)`);
}

async function supprimer(piste) {
  if (!confirm(`Supprimer « ${piste.nom} » de l'appli ?`)) return;
  await transaction('readwrite', (s) => s.delete(piste.id));
  await oublierInfos(piste.id);
  source = source.filter((id) => id !== piste.id);
  pistes.splice(pistes.indexOf(piste), 1);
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
    $('progression').value = 0;
    $('position').textContent = $('duree').textContent = '0:00';
    majCourant();
    majBouton();
  }
  URL.revokeObjectURL(piste.url);
  if (piste.pochette) URL.revokeObjectURL(piste.pochette);
  afficherListe();
  garderPosition();
}

/* ---------- Réception depuis le dépôt privé ---------- */

const DEPOT = 'https://api.github.com/repos/Falcos-0/ma-musique-prive/contents/musiques';
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac' };
const CLE_GITHUB = 'cle-github';
const CLE_RECUS = 'recus';   // morceaux déjà reçus : un morceau supprimé ne revient pas

let reception = false;

async function demander(url, format) {
  const reponse = await fetch(url, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${localStorage.getItem(CLE_GITHUB)}`, Accept: format }
  });
  if (!reponse.ok) throw Object.assign(new Error(`HTTP ${reponse.status}`), { statut: reponse.status });
  return reponse;
}

async function recevoir() {
  if (reception || !base || !localStorage.getItem(CLE_GITHUB)) return;
  reception = true;
  try {
    let liste = [];
    try {
      liste = await (await demander(DEPOT, 'application/vnd.github+json')).json();
    } catch (erreur) {
      // Dossier absent : le dépôt est vide. Une clé sans accès répond aussi 404.
      if (erreur.statut !== 404) throw erreur;
      await demander(DEPOT.replace('/contents/musiques', ''), 'application/vnd.github+json');
    }
    const recus = new Set(JSON.parse(localStorage.getItem(CLE_RECUS) || '[]'));
    const nouveaux = liste.filter((f) => f.type === 'file' && !recus.has(f.sha) && TYPES[f.name.split('.').pop().toLowerCase()]);
    let n = 0;
    for (const f of nouveaux) {
      $('message').textContent = `Réception ${n + 1} sur ${nouveaux.length}…`;
      const octets = await (await demander(f.url, 'application/vnd.github.raw+json')).arrayBuffer();
      const morceau = {
        nom: f.name.replace(/\.[^.]+$/, ''),
        blob: new Blob([octets], { type: TYPES[f.name.split('.').pop().toLowerCase()] }),
        ajoute: Date.now()
      };
      morceau.id = await transaction('readwrite', (s) => s.add(morceau));
      recus.add(f.sha);
      localStorage.setItem(CLE_RECUS, JSON.stringify([...recus]));
      ajouter(morceau);
      n++;
    }
    $('message').textContent = n ? `${n} musique(s) reçue(s).` : 'Aucune nouvelle musique.';
    if (n) noter(`réception : ${n} musique(s)`);
  } catch (erreur) {
    $('message').textContent = [401, 403, 404].includes(erreur.statut)
      ? 'La clé GitHub est refusée. Vérifie-la (dépôt choisi, droit « Contents »).'
      : 'Réception impossible pour le moment (pas d\'internet ?).';
    noter(`réception ratée (${erreur.statut || erreur.name})`);
  } finally {
    reception = false;
  }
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
  majCourant();
  afficherListe();
  return piste;
}

function lire(id) {
  const piste = charger_piste(id);
  if (!piste) return;
  demarrer();
  noter(`début : ${piste.nom}`);
  garderPosition();
}

// Toucher un morceau lit la liste affichée (sans le filtre de recherche).
function choisir(id) {
  contexte = vue;
  source = idsDeLaVue(false);
  composerOrdre(id);
  lire(id);
}

// « Tout lire » et « Aléatoire » lisent ce qui est à l'écran.
function toutLire(aleatoire) {
  const ids = idsDeLaVue(true);
  if (!ids.length) return;
  reglerAleatoire(aleatoire);
  contexte = vue;
  source = ids;
  composerOrdre(null);
  pos = 0;
  lire(ordre[0]);
}

function demarrer() {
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
    if (auto && prefs.repetition === 'non') return;
    if (prefs.aleatoire) melanger(ordre);
    pos = -1;
  }
  pos++;
  lire(ordre[pos]);
}

function precedent() {
  if (audio.currentTime > 3 || !ordre.length) { audio.currentTime = 0; return; }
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

function reglerRepetition(mode) {
  prefs.repetition = mode;
  garderPrefs();
  audio.loop = mode === 'un' && minuterie !== 'fin';
  $('repetition').textContent = `Répéter : ${{ non: 'non', tout: 'tout', un: 'ce morceau' }[mode]}`;
}

/* ---------- File d'attente ---------- */

function mettreEnFile(id, enPremier) {
  if (courantId === null) return choisir(id);
  if (enPremier) file.unshift(id);
  else file.push(id);
  $('message').textContent = enPremier ? 'Sera lu ensuite.' : 'Ajouté à la file d’attente.';
  afficherSuite();
  garderPosition();
}

/* ---------- Arrêt automatique ---------- */

let alarme = null;

function reglerMinuterie(valeur) {
  clearTimeout(alarme);
  minuterie = valeur === 'fin' ? 'fin' : Number(valeur) ? Date.now() + Number(valeur) * 60000 : null;
  if (typeof minuterie === 'number') alarme = setTimeout(verifierMinuterie, minuterie - Date.now());
  audio.loop = prefs.repetition === 'un' && minuterie !== 'fin';
  $('minuterie').value = String(valeur);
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
    ? `Arrêt dans ${Math.max(1, Math.ceil((minuterie - Date.now()) / 60000))} min.`
    : minuterie === 'fin' ? 'Arrêt à la fin du morceau.' : '';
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
  const nom = piste ? piste.nom : 'Rien en lecture';
  document.querySelectorAll('#mini .titre, #lecteur .titre').forEach((e) => { e.textContent = nom; });
  document.querySelector('#mini .pochette').src = piste?.pochette || 'icone-180.png';
  document.querySelector('#lecteur .pochette').src = piste?.pochette || 'icone-512.png';
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = piste ? new MediaMetadata({
      title: piste.nom,
      artist: piste.artistes || 'Ma Musique',
      album: piste.album,
      artwork: [{ src: piste.pochette || new URL('icone-512.png', location.href).href, sizes: '512x512' }]
    }) : null;
  }
  document.querySelector('#lecteur .artiste').textContent = piste?.artistes || '';
  $('coeur').hidden = !piste;
  $('coeur').textContent = piste?.favori ? '♥ Dans tes favoris' : '♡ Ajouter aux favoris';
  $('coeur').setAttribute('aria-pressed', String(!!piste?.favori));
  afficherSuite();
}

function element(balise, classe, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte) e.textContent = texte;
  return e;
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
    const titre = element('button', 'morceau', piste.nom);
    titre.onclick = () => {
      if (rang !== null) file.splice(rang, 1);
      else pos = ordre.indexOf(id);
      lire(id);
    };
    ligne.append(titre);
    if (rang !== null) {
      const retirer = element('button', 'plus', '✕');
      retirer.setAttribute('aria-label', `Retirer ${piste.nom} de la file`);
      retirer.onclick = () => { file.splice(rang, 1); afficherSuite(); garderPosition(); };
      ligne.append(element('small', 'aide', 'file'), retirer);
    }
    suite.append(ligne);
  }
  if (!suite.children.length) suite.append(element('li', 'aide', 'Rien après ce morceau.'));
}

function majBouton() {
  document.querySelectorAll('.lecture').forEach((b) => {
    b.textContent = audio.paused ? '▶\uFE0E' : '⏸\uFE0E';
    b.setAttribute('aria-label', audio.paused ? 'Lecture' : 'Pause');
  });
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
$('recevoir').onclick = async () => {
  const saisie = $('cle').value.trim();
  if (saisie) {
    localStorage.setItem(CLE_GITHUB, saisie);
    $('cle').value = '';
    $('cle').placeholder = 'Clé enregistrée';
  }
  if (!localStorage.getItem(CLE_GITHUB)) $('message').textContent = 'Colle d\'abord ta clé.';
  else await recevoir();
};
$('oublier').onclick = () => {
  localStorage.removeItem(CLE_GITHUB);
  $('cle').value = '';
  $('cle').placeholder = 'github_pat_…';
  $('message').textContent = 'Clé effacée de ce téléphone.';
};
document.querySelectorAll('.lecture').forEach((b) => { b.onclick = basculer; });
document.querySelectorAll('.suivant').forEach((b) => { b.onclick = () => suivant(); });
$('precedent').onclick = precedent;
$('ouvrir').onclick = () => { $('lecteur').hidden = false; afficherSuite(); afficherReste(); };
$('fermer').onclick = () => { $('lecteur').hidden = true; };
$('tout').onclick = () => toutLire(false);
$('hasard').onclick = () => toutLire(true);
$('aleatoire').onclick = () => {
  reglerAleatoire(!prefs.aleatoire);
  composerOrdre(courantId);
  afficherSuite();
  garderPosition();
};
$('repetition').onclick = () => reglerRepetition({ tout: 'un', un: 'non', non: 'tout' }[prefs.repetition]);
$('vitesse').onchange = (e) => {
  prefs.vitesse = Number(e.target.value);
  garderPrefs();
  audio.defaultPlaybackRate = audio.playbackRate = prefs.vitesse;
  majPosition();
};
$('minuterie').onchange = (e) => reglerMinuterie(e.target.value);
$('reprise').onchange = (e) => {
  prefs.reprise = e.target.checked;
  garderPrefs();
  if (prefs.reprise) garderPosition();
  else localStorage.removeItem(CLE_REPRISE);
};
$('progression').oninput = (e) => {
  if (Number.isFinite(audio.duration)) audio.currentTime = (e.target.value / 1000) * audio.duration;
};
$('effacer').onclick = () => { localStorage.removeItem(CLE_JOURNAL); afficherJournal(); };
$('copier').onclick = async () => {
  await navigator.clipboard.writeText(localStorage.getItem(CLE_JOURNAL) || '');
  $('copier').textContent = 'Copié';
};

audio.onended = () => {
  noter('fin du morceau');
  if (minuterie === 'fin') finMinuterie();
  else suivant(true);
};
audio.onplay = () => { majBouton(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; };
audio.onpause = () => {
  majBouton();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  if (!audio.ended) noter(`pause à ${minutes(audio.currentTime)}`);
  garderPosition();
};
audio.onplaying = () => { noter('le son joue'); declarerCommandes(); majPosition(); };
audio.onseeked = majPosition;
audio.onloadedmetadata = () => {
  if (positionAReprendre !== null) {
    audio.currentTime = positionAReprendre;
    positionAReprendre = null;
  }
  $('duree').textContent = minutes(audio.duration);
  majPosition();
};
audio.ontimeupdate = () => {
  $('position').textContent = minutes(audio.currentTime);
  if (audio.duration) $('progression').value = (audio.currentTime / audio.duration) * 1000;
  verifierMinuterie();
  compterEcoute();
  if (!$('lecteur').hidden) afficherReste();
  if (Date.now() - dernierEnregistrement > 5000) garderPosition();
};
audio.onerror = () => { if (audio.error) noter(`erreur audio ${audio.error.code}`); };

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
