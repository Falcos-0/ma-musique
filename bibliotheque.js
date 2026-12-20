'use strict';

// Bibliothèque : listes affichées, recherche, tris, favoris, playlists, modification des infos,
// sauvegarde. Le démarrage de l'appli est à la fin.

let playlists = [];    // { id, nom, morceaux: [identifiants] }
let vue = 'tous';      // liste affichée : « tous », « favoris » ou l'identifiant d'une playlist
let recherche = '';
let ecouteComptee = false;

const playlistAffichee = () => playlists.find((p) => p.id === vue);
const TRIS = {
  ajout: 'Ordre d’ajout', recent: 'Ajoutés récemment', titre: 'Titre',
  artiste: 'Artiste', album: 'Album', ecoutes: 'Les plus écoutés'
};

/* ---------- Enregistrement ---------- */

const garderPlaylists = () => transaction('readwrite', (s) => s.put({ id: 'playlists', liste: playlists }), 'infos');

async function changerInfos(piste, changements) {
  piste.infos = { ...piste.infos, ...changements, id: piste.id };
  appliquerInfos(piste);
  await transaction('readwrite', (s) => s.put(piste.infos), 'infos');
}

async function oublierInfos(id) {
  playlists.forEach((p) => { p.morceaux = p.morceaux.filter((x) => x !== id); });
  await garderPlaylists();
  await transaction('readwrite', (s) => s.delete(id), 'infos');
}

/* ---------- Liste affichée ---------- */

const sansAccents = (texte) => texte.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const comparer = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base', numeric: true });
// Les morceaux sans artiste ou sans album vont à la fin.
const parTexte = (champ) => (a, b) => (!a[champ] - !b[champ]) || comparer(a[champ], b[champ]) || comparer(a.nom, b.nom);

function pistesDeLaVue(avecRecherche) {
  const playlist = playlistAffichee();
  let liste = playlist ? playlist.morceaux.map(trouver).filter(Boolean)
    : vue === 'favoris' ? pistes.filter((p) => p.favori)
    : vue === 'mix' ? mixDuJour(pistes) : [...pistes];
  const tri = prefs.tri || 'ajout';
  if (tri === 'recent') liste.reverse();
  else if (tri === 'titre') liste.sort((a, b) => comparer(a.nom, b.nom));
  else if (tri === 'artiste') liste.sort(parTexte('artistes'));
  else if (tri === 'album') liste.sort(parTexte('album'));
  else if (tri === 'ecoutes') liste.sort((a, b) => b.ecoutes - a.ecoutes || comparer(a.nom, b.nom));
  if (avecRecherche && recherche) {
    const mots = sansAccents(recherche).split(/\s+/).filter(Boolean);
    liste = liste.filter((p) => {
      const texte = sansAccents(`${p.nom} ${p.artistes} ${p.album}`);
      return mots.every((mot) => texte.includes(mot));
    });
  }
  return liste;
}

const idsDeLaVue = (avecRecherche) => pistesDeLaVue(avecRecherche).map((p) => p.id);

const sousTitre = (piste) => [piste.artistes, piste.album,
  prefs.tri === 'ecoutes' ? `${piste.ecoutes} écoute(s)` : ''].filter(Boolean).join(' · ');

function afficherListe() {
  const liste = $('liste');
  liste.textContent = '';
  const visibles = pistesDeLaVue(true);
  visibles.forEach((piste) => {
    const ligne = element('li', piste.id === courantId ? 'actif' : '');
    ligne.dataset.id = piste.id;

    const titre = element('button', 'morceau');
    const vignette = element('img');
    vignette.alt = '';
    const texte = element('span', 'texte');
    texte.append(element('span', 'nom'), element('small', 'infos'));
    titre.append(vignette, texte);
    titre.onclick = () => choisir(piste.id);

    const plus = element('button', 'plus', '⋯');
    plus.onclick = () => ouvrirMenu(piste);

    ligne.append(titre, element('span', 'coeur'), plus);
    liste.append(ligne);
    majLigne(piste);
  });

  $('vide').hidden = visibles.length > 0;
  $('vide').textContent = !pistes.length ? 'Aucune musique. Touche « Importer » et choisis des fichiers audio.'
    : recherche ? 'Aucun résultat.'
    : vue === 'favoris' ? 'Aucun favori. Touche ⋯ sur un morceau pour l’ajouter.'
    : 'Playlist vide. Va dans « Tous les morceaux », touche ⋯ puis « Playlists… ».';
  $('actions').hidden = visibles.length === 0;
  $('outils').hidden = pistes.length === 0;
}

function majLigne(piste) {
  const ligne = document.querySelector(`#liste li[data-id="${piste.id}"]`);
  if (!ligne) return;
  ligne.querySelector('img').src = piste.pochette || 'icone-180.png';
  ligne.querySelector('.nom').textContent = piste.nom;
  ligne.querySelector('.infos').textContent = sousTitre(piste);
  ligne.querySelector('.coeur').textContent = piste.favori ? '♥' : '';
  ligne.querySelector('.plus').setAttribute('aria-label', `Options pour ${piste.nom}`);
}

function afficherVues() {
  if (!['tous', 'favoris', 'mix'].includes(vue) && !playlistAffichee()) vue = 'tous';
  const choix = $('vue');
  choix.textContent = '';
  const option = (liste, valeur, texte) => {
    const o = element('option', '', texte);
    o.value = valeur;
    liste.append(o);
  };
  option(choix, 'tous', 'Tous les morceaux');
  option(choix, 'favoris', '♥ Favoris');
  option(choix, 'mix', '★ Mix du jour');
  playlists.forEach((p) => option(choix, p.id, p.nom));
  choix.value = vue;

  const tri = $('tri');
  tri.textContent = '';
  for (const [valeur, texte] of Object.entries(TRIS)) {
    option(tri, valeur, valeur !== 'ajout' ? texte : playlistAffichee() ? 'Ordre de la playlist' : vue === 'mix' ? 'Ordre du mix' : texte);
  }
  tri.value = prefs.tri || 'ajout';
  afficherDestinations();
  $('renommer').hidden = $('retirer-playlist').hidden = !playlistAffichee();
}

function changerVue(nouvelle) {
  vue = nouvelle;
  afficherVues();
  afficherListe();
}

/* ---------- Favoris et écoutes ---------- */

async function basculerFavori(piste) {
  await changerInfos(piste, { favori: !piste.favori });
  afficherListe();
  if (piste.id === courantId) majCourant();
}

// Une écoute compte après 30 secondes (ou la moitié d'un morceau très court).
function compterEcoute() {
  const piste = trouver(courantId);
  if (ecouteComptee || !piste || !audio.duration || audio.currentTime < Math.min(30, audio.duration / 2)) return;
  ecouteComptee = true;
  changerInfos(piste, { ecoutes: piste.ecoutes + 1 }).then(() => majLigne(piste));
}

/* ---------- Menu d'un morceau ---------- */

let pisteDuMenu = null;

function ouvrirMenu(piste) {
  pisteDuMenu = piste;
  $('menu-titre').textContent = piste.nom;
  $('menu-favori').textContent = piste.favori ? 'Retirer des favoris' : 'Ajouter aux favoris';
  const playlist = playlistAffichee();
  const rang = playlist ? playlist.morceaux.indexOf(piste.id) : -1;
  // Déplacer n'a de sens que si on voit la playlist dans son ordre.
  const deplacable = playlist && (prefs.tri || 'ajout') === 'ajout' && !recherche;
  $('menu-monter').hidden = !deplacable || rang === 0;
  $('menu-descendre').hidden = !deplacable || rang === playlist.morceaux.length - 1;
  $('menu-retirer').hidden = !playlist;
  $('menu').showModal();
}

async function deplacer(sens) {
  const ids = playlistAffichee().morceaux;
  const i = ids.indexOf(pisteDuMenu.id);
  [ids[i], ids[i + sens]] = [ids[i + sens], ids[i]];
  await garderPlaylists();
  afficherListe();
}

/* ---------- Playlists ---------- */

// Demande un nom ; renvoie null si annulé ou vide.
function demanderNom(actuel = '') {
  $('nom-saisie').value = actuel;
  $('nom').returnValue = '';
  $('nom').showModal();
  return new Promise((resoudre) => {
    $('nom').onclose = () => resoudre(($('nom').returnValue === 'ok' && $('nom-saisie').value.trim()) || null);
  });
}

async function creerPlaylist() {
  const nom = await demanderNom();
  if (!nom) return null;
  const playlist = { id: `p${Date.now()}`, nom, morceaux: [] };
  playlists.push(playlist);
  await garderPlaylists();
  return playlist;
}

function afficherChoix() {
  const liste = $('choix-liste');
  liste.textContent = '';
  playlists.forEach((playlist) => {
    const ligne = element('label');
    const coche = element('input');
    coche.type = 'checkbox';
    coche.checked = playlist.morceaux.includes(pisteDuMenu.id);
    coche.onchange = async () => {
      if (coche.checked) playlist.morceaux.push(pisteDuMenu.id);
      else playlist.morceaux = playlist.morceaux.filter((id) => id !== pisteDuMenu.id);
      await garderPlaylists();
      afficherListe();
    };
    ligne.append(coche, element('span', '', playlist.nom));
    liste.append(ligne);
  });
  if (!playlists.length) liste.append(element('p', 'aide', 'Pas encore de playlist.'));
}

/* ---------- Modifier les infos ---------- */

// Une photo de l'iPhone est très lourde : on la réduit avant de la garder.
async function reduireImage(fichier) {
  const image = await createImageBitmap(fichier);
  const echelle = Math.min(1, 600 / Math.max(image.width, image.height));
  const toile = element('canvas');
  toile.width = Math.round(image.width * echelle);
  toile.height = Math.round(image.height * echelle);
  toile.getContext('2d').drawImage(image, 0, 0, toile.width, toile.height);
  return new Promise((resoudre) => toile.toBlob(resoudre, 'image/jpeg', 0.85));
}

function ouvrirEdition(piste) {
  $('edit-titre').value = piste.nom;
  $('edit-artistes').value = piste.artistes;
  $('edit-album').value = piste.album;
  $('edit-image').value = '';
  $('edition').returnValue = '';
  $('edition').onclose = async () => {
    if ($('edition').returnValue !== 'ok' || !trouver(piste.id)) return;
    const changements = {
      titre: $('edit-titre').value.trim(),
      artistes: $('edit-artistes').value.split(',').map((a) => a.trim()).filter(Boolean).join(', '),
      album: $('edit-album').value.trim()
    };
    const fichier = $('edit-image').files[0];
    if (fichier) {
      try { changements.image = await reduireImage(fichier); }
      catch { $('message').textContent = 'Image illisible : la pochette n’a pas changé.'; }
    }
    await changerInfos(piste, changements);
    afficherListe();
    majCourant();
  };
  $('edition').showModal();
}

/* ---------- Sauvegarde ---------- */

// Les identifiants changent après une réinstallation : on reconnaît un morceau à son fichier.
const empreinte = (piste) => `${piste.original}|${piste.blob.size}`;

function contenuSauvegarde() {
  return {
    appli: 'ma-musique',
    morceaux: pistes.map((p) => {
      const { id, image, ...infos } = p.infos;
      return { fichier: empreinte(p), ...infos };
    }),
    playlists: playlists.map((l) => ({ nom: l.nom, morceaux: l.morceaux.map(trouver).filter(Boolean).map(empreinte) }))
  };
}

async function restaurer(texte) {
  const s = JSON.parse(texte);
  if (s.appli !== 'ma-musique') throw new Error('autre fichier');
  const parEmpreinte = new Map(pistes.map((p) => [empreinte(p), p]));
  let retrouves = 0;
  for (const { fichier, ...infos } of s.morceaux) {
    const piste = parEmpreinte.get(fichier);
    if (!piste) continue;
    retrouves++;
    if (Object.keys(infos).length) await changerInfos(piste, infos);
  }
  // Une playlist du même nom est complétée, jamais effacée.
  for (const { nom, morceaux } of s.playlists) {
    let playlist = playlists.find((l) => l.nom === nom);
    if (!playlist) playlists.push(playlist = { id: `p${Date.now()}-${playlists.length}`, nom, morceaux: [] });
    for (const piste of morceaux.map((f) => parEmpreinte.get(f)).filter(Boolean)) {
      if (!playlist.morceaux.includes(piste.id)) playlist.morceaux.push(piste.id);
    }
  }
  await garderPlaylists();
  afficherVues();
  afficherListe();
  majCourant();
  return retrouves;
}

async function sauvegarder() {
  const fichier = new File([JSON.stringify(contenuSauvegarde())], 'ma-musique-sauvegarde.json', { type: 'application/json' });
  // Sur iPhone, la feuille de partage permet « Enregistrer dans Fichiers ».
  if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
    try { await navigator.share({ files: [fichier] }); return; }
    catch (erreur) { if (erreur.name === 'AbortError') return; }
  }
  const lien = element('a');
  lien.href = URL.createObjectURL(fichier);
  lien.download = fichier.name;
  lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 10000);
}

/* ---------- Branchements ---------- */

$('recherche').oninput = (e) => { recherche = e.target.value.trim(); afficherListe(); };
$('vue').onchange = (e) => changerVue(e.target.value);
$('tri').onchange = (e) => { prefs.tri = e.target.value; garderPrefs(); afficherListe(); };
$('nouvelle').onclick = async () => {
  const playlist = await creerPlaylist();
  if (playlist) changerVue(playlist.id);
};
$('renommer').onclick = async () => {
  const playlist = playlistAffichee();
  const nom = await demanderNom(playlist.nom);
  if (!nom) return;
  playlist.nom = nom;
  await garderPlaylists();
  afficherVues();
};
$('retirer-playlist').onclick = async () => {
  const playlist = playlistAffichee();
  if (!confirm(`Supprimer la playlist « ${playlist.nom} » ? Les musiques restent dans l’appli.`)) return;
  playlists.splice(playlists.indexOf(playlist), 1);
  await garderPlaylists();
  changerVue('tous');
};

$('menu-ensuite').onclick = () => { $('menu').close(); mettreEnFile(pisteDuMenu.id, true); };
$('menu-file').onclick = () => { $('menu').close(); mettreEnFile(pisteDuMenu.id, false); };
$('menu-favori').onclick = () => { $('menu').close(); basculerFavori(pisteDuMenu); };
$('menu-playlists').onclick = () => { $('menu').close(); afficherChoix(); $('choix').showModal(); };
$('menu-modifier').onclick = () => { $('menu').close(); ouvrirEdition(pisteDuMenu); };
$('menu-monter').onclick = () => { $('menu').close(); deplacer(-1); };
$('menu-descendre').onclick = () => { $('menu').close(); deplacer(1); };
$('menu-retirer').onclick = async () => {
  $('menu').close();
  const playlist = playlistAffichee();
  playlist.morceaux = playlist.morceaux.filter((id) => id !== pisteDuMenu.id);
  await garderPlaylists();
  afficherListe();
};
$('menu-supprimer').onclick = () => { $('menu').close(); supprimer(pisteDuMenu); };
$('menu-annuler').onclick = () => $('menu').close();
$('choix-fini').onclick = () => $('choix').close();
$('choix-nouvelle').onclick = async () => {
  const playlist = await creerPlaylist();
  if (!playlist) return;
  playlist.morceaux.push(pisteDuMenu.id);
  await garderPlaylists();
  afficherVues();
  afficherChoix();
};
$('coeur').onclick = () => { const piste = trouver(courantId); if (piste) basculerFavori(piste); };
$('sauvegarder').onclick = sauvegarder;
$('restaurer').onchange = async (e) => {
  const fichier = e.target.files[0];
  e.target.value = '';
  if (!fichier) return;
  try {
    const n = await restaurer(await fichier.text());
    $('message').textContent = `Sauvegarde restaurée (${n} morceau(x) retrouvé(s)).`;
  } catch {
    $('message').textContent = 'Ce fichier n’est pas une sauvegarde de Ma Musique.';
  }
};

/* ---------- Démarrage ---------- */

(async () => {
  $('reprise').checked = prefs.reprise;
  $('vitesse').value = String(prefs.vitesse);
  reglerAleatoire(prefs.aleatoire);
  reglerRepetition(prefs.repetition);
  $('actions').hidden = $('outils').hidden = true;
  afficherVues();
  afficherJournal();
  noter('ouverture de l\'appli');
  try {
    base = await ouvrirBase();
    await charger();
    reprendre();
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
    if (localStorage.getItem(CLE_GITHUB)) $('cle').placeholder = 'Clé enregistrée';
    await recevoir();
  } catch (erreur) {
    $('message').textContent = 'Impossible d\'accéder au stockage du téléphone.';
    noter(`stockage indisponible (${erreur && erreur.name})`);
  }
})();
