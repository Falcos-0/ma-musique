'use strict';

const $ = (id) => document.getElementById(id);
const audio = $('audio');

let base = null;
let pistes = [];   // { id, nom, url }
let courant = -1;  // index du morceau chargé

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
    const demande = indexedDB.open('ma-musique', 1);
    demande.onupgradeneeded = () => {
      demande.result.createObjectStore('morceaux', { keyPath: 'id', autoIncrement: true });
    };
    demande.onsuccess = () => resoudre(demande.result);
    demande.onerror = () => rejeter(demande.error);
  });
}

function transaction(mode, action) {
  return new Promise((resoudre, rejeter) => {
    const t = base.transaction('morceaux', mode);
    const demande = action(t.objectStore('morceaux'));
    t.oncomplete = () => resoudre(demande.result);
    t.onerror = t.onabort = () => rejeter(t.error);
  });
}

// Les adresses des fichiers sont préparées à l'avance : écran éteint, iOS
// n'autorise l'enchaînement que si le morceau suivant démarre immédiatement.
const versPiste = (m) => ({ id: m.id, nom: m.nom, url: URL.createObjectURL(m.blob) });

async function charger() {
  const morceaux = await transaction('readonly', (s) => s.getAll());
  pistes = morceaux.map(versPiste);
  afficherListe();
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
      pistes.push(versPiste(morceau));
      ajoutes++;
      afficherListe();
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
  const i = pistes.indexOf(piste);
  pistes.splice(i, 1);
  if (i === courant) {
    courant = -1;
    audio.removeAttribute('src');
    audio.load();
    $('titre').textContent = 'Rien en lecture';
    $('progression').value = 0;
    $('position').textContent = $('duree').textContent = '0:00';
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
    majBouton();
  } else if (i < courant) {
    courant--;
  }
  URL.revokeObjectURL(piste.url);
  afficherListe();
}

/* ---------- Lecture ---------- */

function lire(i) {
  if (!pistes.length) return;
  courant = (i + pistes.length) % pistes.length;
  const piste = pistes[courant];
  audio.src = piste.url;
  demarrer();
  $('titre').textContent = piste.nom;
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: piste.nom,
      artist: 'Ma Musique',
      artwork: [{ src: new URL('icone-512.png', location.href).href, sizes: '512x512', type: 'image/png' }]
    });
  }
  afficherListe();
  noter(`début : ${piste.nom}`);
}

function demarrer() {
  audio.play().catch((erreur) => noter(`lecture refusée (${erreur.name})`));
}

function basculer() {
  if (courant < 0) lire(0);
  else if (audio.paused) demarrer();
  else audio.pause();
}

const suivant = () => lire(courant + 1);

function precedent() {
  if (audio.currentTime > 3) audio.currentTime = 0;
  else lire(courant - 1);
}

/* ---------- Affichage ---------- */

function afficherListe() {
  const liste = $('liste');
  liste.textContent = '';
  pistes.forEach((piste, i) => {
    const ligne = document.createElement('li');
    if (i === courant) ligne.className = 'actif';

    const titre = document.createElement('button');
    titre.className = 'morceau';
    titre.textContent = piste.nom;
    titre.onclick = () => lire(i);

    const croix = document.createElement('button');
    croix.className = 'supprimer';
    croix.textContent = '✕';
    croix.setAttribute('aria-label', `Supprimer ${piste.nom}`);
    croix.onclick = () => supprimer(piste);

    ligne.append(titre, croix);
    liste.append(ligne);
  });
  $('vide').hidden = pistes.length > 0;
}

function majBouton() {
  $('lecture').textContent = audio.paused ? '▶\uFE0E' : '⏸\uFE0E';
  $('lecture').setAttribute('aria-label', audio.paused ? 'Lecture' : 'Pause');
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
$('lecture').onclick = basculer;
$('suivant').onclick = () => (courant < 0 ? lire(0) : suivant());
$('precedent').onclick = () => (courant < 0 ? lire(0) : precedent());
$('progression').oninput = (e) => {
  if (Number.isFinite(audio.duration)) audio.currentTime = (e.target.value / 1000) * audio.duration;
};
$('effacer').onclick = () => { localStorage.removeItem(CLE_JOURNAL); afficherJournal(); };
$('copier').onclick = async () => {
  await navigator.clipboard.writeText(localStorage.getItem(CLE_JOURNAL) || '');
  $('copier').textContent = 'Copié';
};

audio.onended = () => { noter('fin du morceau'); suivant(); };
audio.onplay = () => { majBouton(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; };
audio.onpause = () => {
  majBouton();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  if (!audio.ended) noter(`pause à ${minutes(audio.currentTime)}`);
};
audio.onplaying = () => { noter('le son joue'); majPosition(); };
audio.onseeked = majPosition;
audio.onloadedmetadata = () => { $('duree').textContent = minutes(audio.duration); majPosition(); };
audio.ontimeupdate = () => {
  $('position').textContent = minutes(audio.currentTime);
  if (audio.duration) $('progression').value = (audio.currentTime / audio.duration) * 1000;
};
audio.onerror = () => { if (audio.error) noter(`erreur audio ${audio.error.code}`); };

document.addEventListener('visibilitychange', () => {
  noter(document.visibilityState === 'hidden' ? 'appli mise de côté' : 'appli réaffichée');
});

if ('mediaSession' in navigator) {
  const actions = {
    play: demarrer,
    pause: () => audio.pause(),
    previoustrack: precedent,
    nexttrack: suivant,
    seekto: (d) => { audio.currentTime = d.seekTime; }
  };
  for (const [nom, action] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(nom, action); } catch { /* action non gérée */ }
  }
}

// Safari récent : indique que l'appli est un lecteur de musique.
if (navigator.audioSession) navigator.audioSession.type = 'playback';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

(async () => {
  afficherJournal();
  noter('ouverture de l\'appli');
  try {
    base = await ouvrirBase();
    await charger();
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch (erreur) {
    $('message').textContent = 'Impossible d\'accéder au stockage du téléphone.';
    noter(`stockage indisponible (${erreur && erreur.name})`);
  }
})();
